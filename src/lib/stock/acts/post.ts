/**
 * Проведение акта в Quick Resto и его отмена (списание и приготовление; порт — своего вида).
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
 * чтения, статус акта не меняется) проверяется состав: все непроведённые черновики
 * читаются, и пустой или неразобранный расход — отказ; у каждой позиции выхода должна быть
 * непустая техкарта (в одном черновике позиция с техкартой скрыла бы позицию без неё).
 * Нехватка — по компонентам расхода (остаток на дату акта). Журнал «Списаний» после
 * проведения приготовления не обновляется: этих актов в нём нет.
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
  withActLock,
  type ActCommands,
  type ActFollowUp,
  type MarkPostingResult,
  type ActSnapshot,
  type PayerChoice,
  type QrDoc,
  type QrPort,
} from "./ports.ts";
import { loadScopedAct, portForAct, productClassOf, qrReason, type SendDeps } from "./send.ts";

export type { PostedInfo } from "./ports.ts";
/** Что сделать после проведения и отмены: журнал «Списаний», пересчёт удержания. */
export type PostFollowUp = ActFollowUp;

export type PostDeps = SendDeps & {
  commands: ActCommands;
  sleep?: (ms: number) => Promise<void>;
};

export type Shortage = { name: string; before: number; after: number };

export type PostResult =
  | { ok: true; shortages: Shortage[]; notice: string | null }
  | { ok: false; error: string };

/** Ожидание `processed` / `UNPROCESSED`: до 5 с, как у инвентаризации. */
const WAIT = { attempts: 6, delayMs: 1000 };

const round = (value: number) => Math.round(value * 1e6) / 1e6;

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

/**
 * Проверка состава приготовления до начала проведения (только чтения). Отказ — текст для
 * человека; иначе свежие чтения непроведённых черновиков (по id Quick Resto) для «нехватки».
 */
async function checkCooking(port: QrPort, act: ActSnapshot): Promise<{ fresh: Map<number, QrDoc> } | { error: string }> {
  const fresh = new Map<number, QrDoc>();
  try {
    for (const doc of act.docs) {
      if (doc.deleted || doc.processed || doc.qrExternalId === null) continue;
      const current = await port.read(doc.qrExternalId);
      fresh.set(doc.qrExternalId, current);
      if (current.deleted || current.processed) continue;
      if (current.components === null) return { error: COMPONENTS_UNREADABLE };
      if ((current.components ?? []).length === 0) return { error: NO_ROUTE_CARD };
    }
    const checked = new Set<number>();
    for (const line of act.lines) {
      if (line.productExternalId === null || checked.has(line.productExternalId)) continue;
      checked.add(line.productExternalId);
      const className = productClassOf(line);
      const rows = className ? await port.routeCard(className, line.productExternalId) : [];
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
    if (c.storeQuantity === null || c.storeQuantity >= c.quantity) continue;
    result.push({ name: c.name, before: round(c.storeQuantity), after: round(c.storeQuantity - c.quantity) });
  }
  return result;
}

/** Строки, которых на складе меньше, чем списываем (остаток до проведения). */
function shortagesOf(doc: QrDoc, names: Map<number, string>): Shortage[] {
  const result: Shortage[] = [];
  for (const item of doc.invoiceItems) {
    const before = item.storeQuantity;
    const amount = item.actualAmount;
    if (typeof before !== "number" || typeof amount !== "number" || before >= amount) continue;
    const productId = item.product && typeof item.product.id === "number" ? item.product.id : null;
    const name =
      (productId !== null ? names.get(productId) : undefined) ??
      (typeof item.productName === "string" ? item.productName : `Позиция ${productId ?? item.id}`);
    result.push({ name, before: round(before), after: round(before - amount) });
  }
  return result;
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
    // Приготовление без состава провести нельзя: отказ до начала проведения — акт
    // остаётся в прежнем статусе (его можно поправить или удалить). Неотправленный акт
    // проверять нечем — откажет команда проведения.
    let fresh = new Map<number, QrDoc>();
    if (cooking && (act.status === "pending" || act.status === "posting")) {
      const checked = await checkCooking(port, act);
      if ("error" in checked) return { ok: false, error: checked.error };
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

    const names = new Map<number, string>();
    for (const line of act.lines) if (line.productExternalId !== null) names.set(line.productExternalId, line.productName);

    let employee: { externalId: number; shortName: string } | null;
    try {
      // У приготовления корреспондента нет (плательщика база не даёт).
      employee = cooking ? null : await employeeFor(deps, act.accountId, posting);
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
          throw new Error(`Акт ${label} удалён в Quick Resto — отмените проведение, и акт отправится заново`);
        if (!current.processed) {
          shortages.push(...(cooking ? componentShortagesOf(current) : shortagesOf(current, names)));
          // У приготовления корреспондента нет: ни смены на сотрудника, ни возврата «Особого».
          if (!cooking && employee) {
            if (!(current.customerType === "EMPLOYEE" && operatorId(current) === employee.externalId))
              await port.updateCustomer(current, employee);
          } else if (!cooking && current.customerType === "EMPLOYEE") {
            // Плательщик сменился с «Один сотрудник» (проведение отменяли): документ снова
            // «Особый» с причиной своей группы, иначе журнал покажет прежнего сотрудника.
            await port.restoreSpecial(current, qrReason(act, doc.reasonExternalId));
          }
          await port.process(id);
          const after = await readUntil(() => port.read(id), (d) => d.processed === true, { ...WAIT, sleep });
          if (after.processed !== true) throw new Error(`Quick Resto не провёл акт ${label} — попробуйте ещё раз`);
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
    if (deps.followUp && !cooking) {
      try {
        notice = await deps.followUp.afterPosted({
          accountId: act.accountId,
          venueId: act.venueId,
          actId,
          qrExternalIds: posting.docs.map((d) => d.qrExternalId).filter((id): id is number => id !== null),
          payerPool: posting.payerPool,
          source: "manager",
        });
      } catch (error) {
        // Акт проведён; обновление журнала и пересчёт догонит расписание.
        console.error("[stock-acts] после проведения:", error instanceof Error ? error.message : error);
      }
    }
    return { ok: true, shortages, notice };
  });
}

/**
 * Отменить проведение: `unprocess` каждого документа, ожидание `UNPROCESSED` (до 5 с),
 * затем `stock_act_mark_unposted` (статус «Ждёт проведения», журнал `unposted`).
 * Частичный сбой (часть документов уже не проведена) оставляет акт со статусом и
 * `last_error`: повтор продолжает с проведённых, а фоновая сверка доводит статус до
 * того, что в Quick Resto, если повтора не будет.
 * Право «Проводить акты» вызывающий проверяет до вызова, а заведение акта — сама функция
 * (`deps.scope`): Quick Resto меняется раньше команды базы. После отмены обновляется журнал
 * «Списаний» (`followUp.refreshJournal`): иначе он показывал бы акт проведённым.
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
    // Приготовление после `unprocess` сразу UNPROCESSED; списание проходит через CANCELLING.
    const settled = (d: QrDoc) => d.processed !== true && (d.processingState == null || d.processingState === "UNPROCESSED");
    for (const doc of act.docs) {
      if (doc.deleted || doc.qrExternalId === null) continue;
      const id = doc.qrExternalId;
      try {
        let current = await port.read(id);
        if (current.processed === true) await port.unprocess(id);
        if (!settled(current) || current.processed === true) {
          current = await readUntil(() => port.read(id), settled, { ...WAIT, sleep });
        }
        if (!settled(current))
          throw new Error(
            `Quick Resto ещё отменяет проведение акта ${current.documentNumber || doc.qrNumber || id} — обновите карточку через минуту`,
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
    await refreshJournalQuietly(deps.followUp, deps.scope);
    return { ok: true as const };
  });
}
