/**
 * Проведение акта в Quick Resto и его отмена (списание, приготовление, переработка; порт — своего вида).
 *
 * Проведение: `stock_act_mark_posting` (права, «правка дошла до Quick Resto», статус
 * «проводится», затем выбранный плательщик — той же командой) → для каждого непроведённого документа: свежий `read` (остатки до
 * проведения — «было → станет»), при плательщике «Один сотрудник» со связкой Quick Resto —
 * смена корреспондента на сотрудника, `process`, `read` до `processed` → отметка документа
 * → `stock_act_mark_posted` → обновление журнала «Списаний» и пересчёт удержания
 * (документ, оставшийся «на сотрудника» от прежнего плательщика, сначала снова «Особый»)
 * (`followUp`). Частичный сбой: проведённые документы отмечены, акт остаётся «проводится»
 * с `last_error`; повтор продолжает с непроведённых.
 * Приготовление: корреспондента и плательщика нет. До `stock_act_mark_posting` (только
 * чтения, статус акта не меняется) сверяются ревизия и «правка дошла до Quick Resto» (те
 * же отказы, что у команды, — чтобы не читать Quick Resto зря) и проверяется состав:
 * непроведённые черновики читаются, и пустой или неразобранный расход — отказ; у каждой
 * позиции выхода в этих черновиках (по складу) должна быть непустая техкарта (в одном
 * черновике позиция с техкартой скрыла бы позицию без неё). Строки техкарты при этом не
 * разбираются: достаточно, что они есть. Не осталось непроведённых черновиков — проверять
 * нечего. Отказ повтора «проводится» пишется в `last_error`: карточка показывает причину.
 * Нехватка — по компонентам расхода (остаток на дату акта, с единицей компонента). Журнал
 * «Списаний» после проведения и отмены приготовления не обновляется: этих актов в нём нет.
 * Переработка: корреспондента, плательщика и журнала тоже нет; перед `process` в документе
 * должны быть и ушедшее, и результат. Проводит её обычно не человек, а сам акт
 * (`autopost.ts`) — теми же шагами, но серверными командами.
 * Акт другого заведения (`deps.scope`) не трогается: «Акт не найден» до любых вызовов.
 *
 * Без импортов из `@/...`: node:test импортирует файл напрямую.
 */
import {
  errorMessage,
  qrErrorText,
  readUntil,
  realSleep,
  refreshJournalQuietly,
  refreshSuppliesQuietly,
  withActLock,
  type ActCommands,
  type ActFollowUp,
  type MarkPostingResult,
  type ActSnapshot,
  type PayerChoice,
  type QrDoc,
  type QrPort,
} from "./ports.ts";
import { docNumber } from "../../format/number.ts";
import { round5 } from "./cooking.ts";
import { itemRole, loadScopedAct, portForAct, productClassOf, qrReason, supplyDocMatches, type SendDeps } from "./send.ts";
import { madeProducts, withdrawals } from "./withdraw.ts";

export type { PostedInfo } from "./ports.ts";
/** Что сделать после проведения и отмены: журнал «Списаний», пересчёт удержания. */
export type PostFollowUp = ActFollowUp;

export type PostDeps = SendDeps & {
  commands: ActCommands;
  sleep?: (ms: number) => Promise<void>;
};

/** Нехватка «было → станет». `unitName` — у продукта из техкарты (единица компонента). */
export type Shortage = { name: string; unitName?: string | null; before: number; after: number };

export type PostResult =
  | { ok: true; shortages: Shortage[]; notice: string | null }
  | { ok: false; error: string };

/** Ожидание `processed` / `UNPROCESSED`: до 5 с, как у инвентаризации. */
const WAIT = { attempts: 6, delayMs: 1000 };


/** Короткое имя сотрудника для корреспондента Quick Resto: «Имя Фамилия» → «Фамилия И.». */
export function employeeShortName(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return words[0] ?? "";
  return `${words[words.length - 1]} ${words[0].charAt(0)}.`;
}

function operatorId(doc: QrDoc): number | null {
  const operator = doc.operator;
  return operator && typeof operator === "object" && typeof (operator as { id?: unknown }).id === "number"
    ? ((operator as { id: number }).id)
    : null;
}

/** Расход по техкарте пуст: у позиции нет техкарты в Quick Resto. */
export const NO_ROUTE_CARD = "У позиции нет техкарты в Quick Resto — проверьте техкарту и проведите ещё раз";

/** Расход черновика пришёл, но не разобран: состав не проверить. */
export const COMPONENTS_UNREADABLE = "Не удалось проверить состав в Quick Resto — попробуйте ещё раз";

/** Те же тексты, что у `stock_act_mark_posting` (526). */
export const ACT_CHANGED = "Акт изменили — обновите карточку и проверьте";
export const EDIT_NOT_SYNCED = "Правка ещё не дошла до Quick Resto — подождите минуту и попробуйте снова";

/**
 * Проверка состава приготовления до начала проведения (только чтения). Отказ — текст для
 * человека; иначе свежие чтения непроведённых черновиков (по id Quick Resto) для «нехватки».
 * Проверяются только черновики, которые ещё предстоит провести, и позиции их складов.
 */
async function checkCooking(port: QrPort, act: ActSnapshot): Promise<{ fresh: Map<number, QrDoc> } | { error: string }> {
  const fresh = new Map<number, QrDoc>();
  const open = act.docs.filter((doc) => !doc.deleted && !doc.processed && doc.qrExternalId !== null);
  if (open.length === 0) return { fresh };
  try {
    const stores = new Set<number>();
    for (const doc of open) {
      const current = await port.read(doc.qrExternalId as number);
      fresh.set(doc.qrExternalId as number, current);
      if (current.deleted || current.processed) continue;
      if (current.components === null) return { error: COMPONENTS_UNREADABLE };
      if ((current.components ?? []).length === 0) return { error: NO_ROUTE_CARD };
      stores.add(doc.storeExternalId);
    }
    const checked = new Set<number>();
    for (const line of act.lines) {
      if (line.storeExternalId === null || !stores.has(line.storeExternalId)) continue;
      const className = productClassOf(line);
      if (line.productExternalId === null || !className)
        return { error: `Позиция «${line.productName}» не связана с Quick Resto — синхронизируйте номенклатуру` };
      if (checked.has(line.productExternalId)) continue;
      checked.add(line.productExternalId);
      const rows = await port.routeCard(className, line.productExternalId);
      if (rows.length === 0) return { error: `У позиции «${line.productName}» нет техкарты в Quick Resto` };
    }
  } catch (error) {
    return { error: qrErrorText(error) };
  }
  return { fresh };
}

/** Компоненты расхода приготовления, которых на складе меньше, чем спишется. */
function componentShortagesOf(doc: QrDoc): Shortage[] {
  const result: Shortage[] = [];
  for (const c of doc.components ?? []) {
    if (c.storeQuantity === null) continue;
    // Точность Quick Resto — 5 знаков: нехватка, которая округляется в ноль, — не нехватка.
    const after = round5(c.storeQuantity - c.quantity);
    if (after >= 0) continue;
    result.push({ name: c.name, unitName: c.unitName, before: round5(c.storeQuantity), after });
  }
  return result;
}

/**
 * Чего на складе меньше, чем спишет документ (остаток до проведения): самих позиций, а у блюда,
 * полуфабриката и модификатора — того, что велит «Метод списания» (`withdraw.ts`).
 */
async function shortagesOf(port: QrPort, act: ActSnapshot, doc: QrDoc, storeExternalId: number): Promise<Shortage[]> {
  const byProduct = new Map(act.lines.map((l) => [l.productExternalId, l]));
  const lines = doc.invoiceItems.flatMap((item, i) => {
    const productId = item.product && typeof item.product.id === "number" ? item.product.id : null;
    if (typeof item.actualAmount !== "number") return [];
    const line = byProduct.get(productId);
    return [
      {
        id: String(i),
        // Строка без товара — сама по себе: ни с чем не складывается.
        productExternalId: productId ?? -1 - i,
        storeExternalId,
        name:
          line?.productName ??
          (typeof item.productName === "string" ? item.productName : `Позиция ${productId ?? item.id}`),
        unitName: null,
        quantity: item.actualAmount,
        before: typeof item.storeQuantity === "number" ? item.storeQuantity : null,
      },
    ];
  });
  const inDoc = new Set(lines.map((l) => l.productExternalId));
  const products = await madeProducts(
    port,
    act.lines.filter((l) => l.productExternalId !== null && inDoc.has(l.productExternalId)),
  );
  const result = new Map<string, Shortage>();
  for (const { moves } of withdrawals(lines, products))
    for (const m of moves) {
      if (m.before === null || m.after === null || m.after >= 0) continue;
      const shortage = { name: m.name, before: m.before, after: m.after };
      // Единицу самих позиций знает акт, у продукта из техкарты она своя.
      result.set(`${m.own}:${m.name}`, m.own ? shortage : { ...shortage, unitName: m.unitName });
    }
  return [...result.values()];
}

/** Черновик накладной в Quick Resto не тот, что в Sheerly: провелась бы чужая цена. */
export const SUPPLY_DIFFERS =
  "В Quick Resto накладная отличается от этой — откройте «Изменить», проверьте и сохраните ещё раз";

/** Накладная перед проведением: в Quick Resto те же поставщик, номер, склад и деньги. */
async function checkSupply(port: QrPort, act: ActSnapshot): Promise<{ fresh: Map<number, QrDoc> } | { error: string }> {
  const fresh = new Map<number, QrDoc>();
  try {
    for (const doc of act.docs) {
      if (doc.deleted || doc.qrExternalId === null) continue;
      const current = await port.read(doc.qrExternalId);
      if (current.deleted) continue;
      if (!supplyDocMatches(current, act, act.lines)) return { error: SUPPLY_DIFFERS };
      fresh.set(doc.qrExternalId, current);
    }
  } catch (error) {
    return { error: qrErrorText(error) };
  }
  return { fresh };
}

/** Только ушедшее со склада «откуда»; неполный документ (без ушедшего или результата) не проводим. */
function spentOf(doc: QrDoc, label: string): QrDoc {
  const spent = doc.invoiceItems.filter((item) => itemRole(item) === "out");
  if (spent.length === 0 || spent.length === doc.invoiceItems.length)
    throw new Error(`Акт ${docNumber(label)} в Quick Resto неполный — отмените проведение и сохраните акт ещё раз`);
  return { ...doc, invoiceItems: spent };
}

async function employeeFor(deps: PostDeps, accountId: string, posting: MarkPostingResult) {
  if (posting.payerPool !== "personal" || !posting.payerKey) return null;
  const employee = await deps.db.loadEmployee(accountId, posting.payerKey);
  // Нет связки с Quick Resto — акт остаётся «Особый»; разнесение всё равно сохранится.
  if (!employee || employee.quickrestoId === null) return null;
  return { externalId: employee.quickrestoId, shortName: employeeShortName(employee.name) };
}

/**
 * Провести акт. `revision` — ревизия карточки, которую видел ответственный; `payer` —
 * «кто платит», выбранный при проведении (null — не менять): его записывает команда начала
 * проведения после своих проверок, так что отказ в проведении плательщика не меняет.
 */
export function postStockAct(
  deps: PostDeps,
  actId: string,
  revision: number,
  payer: PayerChoice | null = null,
): Promise<PostResult> {
  return withActLock(actId, async (): Promise<PostResult> => {
    const act = await loadScopedAct(deps, actId);
    if (!act) return { ok: false, error: "Акт не найден" };
    let port: QrPort;
    try {
      port = portForAct(deps, act);
    } catch (error) {
      return { ok: false, error: errorMessage(error, "Не удалось начать проведение акта") };
    }
    const cooking = act.kind === "cooking";
    const writeoff = act.kind === "writeoff";
    const supply = act.kind === "supply";
    // Приготовление без состава провести нельзя: отказ до начала проведения — акт
    // остаётся в прежнем статусе (его можно поправить или удалить). Неотправленный акт
    // проверять нечем — откажет команда проведения. Устаревшую карточку и не дошедшую
    // правку команда отклонит всё равно — отказ сразу, без чтений Quick Resto.
    let fresh = new Map<number, QrDoc>();
    if ((cooking || supply) && (act.status === "pending" || act.status === "posting")) {
      if (act.status === "pending" && (act.qrSyncedRevision === null || act.qrSyncedRevision < act.revision))
        return { ok: false, error: EDIT_NOT_SYNCED };
      if (act.revision !== revision) return { ok: false, error: ACT_CHANGED };
      const checked = supply ? await checkSupply(port, act) : await checkCooking(port, act);
      if ("error" in checked) {
        if (act.status === "posting") {
          try {
            await deps.db.setLastError(actId, "posting", checked.error);
          } catch {
            // Причина — подсказка карточке; отказ человек видит и в ответе.
          }
        }
        return { ok: false, error: checked.error };
      }
      fresh = checked.fresh;
    }
    let posting: MarkPostingResult;
    try {
      posting = await deps.commands.markPosting(actId, revision, payer);
    } catch (error) {
      return { ok: false, error: errorMessage(error, "Не удалось начать проведение акта") };
    }
    const sleep = deps.sleep ?? realSleep;
    const fail = async (error: unknown): Promise<PostResult> => {
      const text = qrErrorText(error);
      try {
        await deps.db.setLastError(actId, "posting", text);
      } catch {
        // Текст сбоя — подсказка; без него акт всё равно остаётся «проводится».
      }
      return { ok: false, error: text };
    };

    let employee: { externalId: number; shortName: string } | null;
    try {
      // Корреспондент есть только у списания (плательщика другим видам база не даёт).
      employee = !writeoff ? null : await employeeFor(deps, act.accountId, posting);
    } catch (error) {
      return fail(error);
    }

    const pending = posting.docs.filter((doc) => !doc.processed);
    const shortages: Shortage[] = [];
    for (const doc of pending) {
      try {
        const id = doc.qrExternalId;
        if (id === null) throw new Error("Акт ещё не отправлен в Quick Resto — дождитесь отправки");
        const current = fresh.get(id) ?? (await port.read(id));
        const label = current.documentNumber || doc.qrNumber || String(id);
        if (current.deleted)
          throw new Error(`Акт ${docNumber(label)} удалён в Quick Resto — отмените проведение, и акт отправится заново`);
        if (!current.processed) {
          const spent = act.kind === "processing" ? spentOf(current, label) : current;
          // Приход на склад ничего не спишет.
          if (!supply) shortages.push(...(cooking ? componentShortagesOf(current) : await shortagesOf(port, act, spent, doc.storeExternalId)));
          // Корреспондент — только у списания: ни смены на сотрудника, ни возврата «Особого».
          if (writeoff && employee) {
            if (!(current.customerType === "EMPLOYEE" && operatorId(current) === employee.externalId))
              await port.updateCustomer(current, employee);
          } else if (writeoff && current.customerType === "EMPLOYEE") {
            // Плательщик сменился с «Один сотрудник» (проведение отменяли): документ снова
            // «Особый» с причиной своей группы, иначе журнал покажет прежнего сотрудника.
            await port.restoreSpecial(current, qrReason(act, doc.reasonExternalId));
          }
          await port.process(id);
          const after = await readUntil(() => port.read(id), (d) => d.processed === true, { ...WAIT, sleep });
          if (after.processed !== true) throw new Error(`Quick Resto не провёл акт ${docNumber(label)} — попробуйте ещё раз`);
        }
        await deps.db.markDocProcessed(doc.id);
      } catch (error) {
        return fail(error);
      }
    }

    try {
      await deps.commands.markPosted(actId);
    } catch (error) {
      // В Quick Resto всё проведено: фоновая сверка отметит акт проведённым.
      return { ok: false, error: errorMessage(error, "Акт проведён в Quick Resto, но не отмечен — обновите карточку") };
    }

    let notice: string | null = null;
    // Журнал «Списаний» и удержание — только у списания.
    if (deps.followUp && writeoff) {
      try {
        notice = await deps.followUp.afterPosted({
          accountId: act.accountId,
          venueId: act.venueId,
          actId,
          qrExternalIds: posting.docs.map((d) => d.qrExternalId).filter((id): id is number => id !== null),
          occurredAt: act.occurredAt,
          payerPool: posting.payerPool,
          source: "manager",
        });
      } catch (error) {
        // Акт проведён; обновление журнала и пересчёт догонит расписание.
        console.error("[stock-acts] после проведения:", error instanceof Error ? error.message : error);
      }
    }
    if (supply) await refreshSuppliesQuietly(deps.followUp, deps.scope);
    return { ok: true, shortages, notice };
  });
}

/**
 * Отменить проведение: `unprocess` каждого документа, ожидание `UNPROCESSED` (до 5 с),
 * затем `stock_act_mark_unposted` (статус «Ждёт проведения», журнал `unposted`).
 * Частичный сбой (часть документов уже не проведена) оставляет акт со статусом и
 * `last_error` (отметки документов снимаются до `unprocess`, а переработка перестаёт
 * проводиться сама ещё раньше): повтор продолжает с проведённых, а фоновая сверка доводит статус до
 * того, что в Quick Resto, если повтора не будет.
 * Право «Проводить акты» вызывающий проверяет до вызова, а заведение акта — сама функция
 * (`deps.scope`): Quick Resto меняется раньше команды базы. После отмены списания
 * обновляется журнал «Списаний» (`followUp.refreshJournal`): иначе он показывал бы акт
 * проведённым.
 */
export function unpostStockAct(
  deps: PostDeps,
  actId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return withActLock(actId, async () => {
    const act = await loadScopedAct(deps, actId);
    if (!act) return { ok: false as const, error: "Акт не найден" };
    if (act.status === "pending") return { ok: true as const };
    if (act.status !== "posted" && act.status !== "posting")
      return { ok: false as const, error: "Акт не проведён — обновите карточку" };
    const sleep = deps.sleep ?? realSleep;
    let port: ReturnType<typeof portForAct>;
    try {
      port = portForAct(deps, act);
    } catch (error) {
      return { ok: false as const, error: errorMessage(error, "Не удалось отменить проведение") };
    }
    // Оплата и связанный расход держатся за проведённый документ: сначала снимают их.
    if (act.kind === "supply") {
      try {
        await deps.commands.checkUnpost?.(actId);
        for (const doc of act.docs) {
          if (doc.deleted || doc.qrExternalId === null) continue;
          if ((await port.read(doc.qrExternalId)).paid === true)
            return { ok: false as const, error: "Накладная отмечена оплаченной — сначала снимите отметку оплаты" };
        }
      } catch (error) {
        return { ok: false as const, error: qrErrorText(error) };
      }
    }
    // Приготовление после `unprocess` сразу UNPROCESSED; списание проходит через CANCELLING.
    if (act.autoPost) {
      try {
        await deps.db.stopAutoPost(actId);
      } catch (error) {
        return { ok: false as const, error: errorMessage(error, "Не удалось отменить проведение") };
      }
    }
    const settled = (d: QrDoc) => d.processed !== true && (d.processingState == null || d.processingState === "UNPROCESSED");
    for (const doc of act.docs) {
      if (doc.deleted || doc.qrExternalId === null) continue;
      const id = doc.qrExternalId;
      try {
        let current = await port.read(id);
        if (doc.processed) await deps.db.markDocUnprocessed(doc.id);
        if (current.processed === true) await port.unprocess(id);
        if (!settled(current) || current.processed === true) {
          current = await readUntil(() => port.read(id), settled, { ...WAIT, sleep });
        }
        if (!settled(current))
          throw new Error(
            `Quick Resto ещё отменяет проведение акта ${docNumber(current.documentNumber || doc.qrNumber || id)} — обновите карточку через минуту`,
          );
      } catch (error) {
        const text = qrErrorText(error);
        try {
          await deps.db.setLastError(actId, act.status, text);
        } catch {
          // Без отметки акт всё равно в прежнем статусе; ошибку человек видит в ответе.
        }
        return { ok: false as const, error: text };
      }
    }
    try {
      await deps.commands.markUnposted(actId);
    } catch (error) {
      return { ok: false as const, error: errorMessage(error, "Не удалось отменить проведение") };
    }
    // Приготовления и переработки в журнале «Списаний» нет.
    if (act.kind === "writeoff") await refreshJournalQuietly(deps.followUp, deps.scope, [act.occurredAt]);
    if (act.kind === "supply") await refreshSuppliesQuietly(deps.followUp, deps.scope);
    return { ok: true as const };
  });
}
