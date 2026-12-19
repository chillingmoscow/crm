/**
 * Отправка акта списания в Quick Resto черновиками и правка этих черновиков.
 *
 * Акт Sheerly пишется одним документом Quick Resto на пару «склад, причина»
 * (`planQrDocuments`). Отправка — сверка «что должно быть» с тем, что уже есть:
 *  - документ уже известен (`stock_act_qr_docs.qr_external_id`) — читаем его и
 *    сравниваем строки: совпало — не трогаем, не хватает строк — дописываем, иначе
 *    (правка) — удаляем и создаём заново;
 *  - документ неизвестен, но попытка могла его создать (таймаут, обрыв, сбой процесса) —
 *    сначала ищем по метке `Sheerly:<id>` в комментарии, и только потом создаём;
 *  - группа исчезла после правки — документ удаляется.
 * Правка меняет строки удалением документа и созданием нового: проверены на проде
 * только создание строки и удаление документа (Task 0), правка и удаление отдельной
 * строки акта списания — нет. Quick Resto отдаёт номер удалённого акта снова, поэтому
 * номер обычно сохраняется.
 *
 * Запись не повторяется вслепую: неясный исход создания (таймаут, обрыв, 5xx) — статус
 * `send_unknown`, следующая попытка ищет по метке. Ошибка до создания — `send_failed`.
 * Итог всегда пишется `stock_act_record_send` с ревизией, которую записали в Quick Resto.
 *
 * Без импортов из `@/...`: node:test импортирует файл напрямую.
 */
import { planQrDocuments, type QrDocumentPlan } from "./plan.ts";
import { actMarker, discardComment, discardInvoiceBody, discardItemBody } from "./qr-body.ts";
import {
  isAmbiguousQrError,
  qrErrorText,
  withAccountCreateLock,
  withActLock,
  type ActDocRow,
  type ActLineRow,
  type ActSnapshot,
  type ActsStore,
  type QrDoc,
  type QrDocHeader,
  type QrPort,
  type SendDocRecord,
} from "./ports.ts";

export type { QrPort } from "./ports.ts";

export type SendDeps = { db: ActsStore; port: QrPort; now: () => number };

type SendStatus = "pending" | "send_failed" | "send_unknown";
export type SendResult = { status: SendStatus; error?: string };

const MEASURE_UNIT_CLASS = "ru.edgex.quickresto.modules.core.dictionaries.measureunits.MeasureUnit";
const REASON_CLASS = "ru.edgex.quickresto.modules.core.dictionaries.orderdiscardreasons.OrderDiscardReason";
const PRODUCT_CLASS_BY_KIND: Record<string, string> = {
  ingredient: "ru.edgex.quickresto.modules.warehouse.nomenclature.singleproduct.SingleProduct",
  semi_finished: "ru.edgex.quickresto.modules.warehouse.nomenclature.semiproduct.SemiProduct",
  dish: "ru.edgex.quickresto.modules.warehouse.nomenclature.dish.Dish",
};

/** Свежий акт (сохранён только что и ещё не отправлялся) по метке не ищем. */
const FRESH_ACT_MS = 2 * 60_000;
/** Окно поиска по метке: от даты акта назад (дата документа = дата акта). */
const MARKER_WINDOW_MS = 10 * 60_000;
/** Количество в Quick Resto — с точностью до тысячной. */
const AMOUNT_EPS = 0.0005;

const STATUS_RANK: Record<SendStatus, number> = { pending: 0, send_failed: 1, send_unknown: 2 };

/** Итог одной отправки: документы для `record_send`, худший статус и первая ошибка. */
class Outcome {
  docs: SendDocRecord[] = [];
  status: SendStatus = "pending";
  error: string | null = null;

  /**
   * Документ для `record_send`. Повторная запись того же документа Quick Resto
   * сливается с прежней (на её месте — порядок «удалён старый → создан новый» важен).
   */
  doc(record: SendDocRecord) {
    const same =
      record.qrExternalId !== null ? this.docs.find((d) => d.qrExternalId === record.qrExternalId) : undefined;
    if (same) Object.assign(same, record, { qrNumber: record.qrNumber ?? same.qrNumber });
    else this.docs.push(record);
  }

  fail(error: unknown, unknown: boolean) {
    const status: SendStatus = unknown ? "send_unknown" : "send_failed";
    if (STATUS_RANK[status] > STATUS_RANK[this.status]) {
      this.status = status;
      this.error = qrErrorText(error);
    } else if (this.error === null) {
      this.error = qrErrorText(error);
    }
  }

  result(): SendResult {
    return this.status === "pending" ? { status: "pending" } : { status: this.status, error: this.error ?? undefined };
  }
}

type GroupKey = { storeExternalId: number; reasonExternalId: number | null };

function sameGroup(a: GroupKey, b: GroupKey) {
  return a.storeExternalId === b.storeExternalId && a.reasonExternalId === b.reasonExternalId;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isSynced(act: ActSnapshot) {
  return act.qrSyncedRevision !== null && act.qrSyncedRevision >= act.revision;
}

/** Склад документа из ответа `select`/`read`; null — поле не пришло. */
function storeIdOf(doc: QrDocHeader): number | null {
  const store = doc.store;
  return isObject(store) && typeof store.id === "number" ? store.id : null;
}

/** Причина документа; undefined — поле не пришло (сравнивать нечем). */
function reasonIdOf(doc: QrDocHeader): number | null | undefined {
  if (!("discardReason" in doc)) return undefined;
  const reason = doc.discardReason;
  if (reason === null || reason === undefined) return null;
  return isObject(reason) && typeof reason.id === "number" ? reason.id : undefined;
}

function fitsGroup(doc: QrDocHeader, key: GroupKey) {
  if (storeIdOf(doc) !== key.storeExternalId) return false;
  const reason = reasonIdOf(doc);
  return reason === undefined || reason === key.reasonExternalId;
}

/** Строки акта, проверенные для отправки. */
type SendLine = ActLineRow & { productExternalId: number; storeExternalId: number };

function sendLines(act: ActSnapshot): SendLine[] {
  if (act.kind !== "writeoff") throw new Error("Приготовление пока не отправляется в Quick Resto");
  if (act.lines.length === 0) throw new Error("В акте нет позиций");
  return act.lines.map((line) => {
    if (line.productExternalId === null)
      throw new Error(`Позиция «${line.productName}» не связана с Quick Resto — синхронизируйте номенклатуру`);
    if (line.storeExternalId === null)
      throw new Error(`Для позиции «${line.productName}» не настроен склад — обратитесь к управляющему`);
    return line as SendLine;
  });
}

function planGroups(lines: SendLine[]): QrDocumentPlan[] {
  return planQrDocuments(
    lines.map((line) => ({
      id: line.id,
      productExternalId: line.productExternalId,
      productClass: PRODUCT_CLASS_BY_KIND[line.productKind] ?? "",
      measureUnitId: line.measureUnit.id ?? 0,
      quantity: line.quantity,
      reasonExternalId: line.reasonExternalId,
      storeExternalId: line.storeExternalId,
    })),
  );
}

/** Объект товара с единицей измерения, пригодной для строки (`{id, className}` минимум). */
function withMeasureUnit(product: unknown, line: ActLineRow): Record<string, unknown> | null {
  if (!isObject(product)) return null;
  const unit = isObject(product.measureUnit) ? product.measureUnit : {};
  const id = typeof unit.id === "number" ? unit.id : line.measureUnit.id;
  if (typeof id !== "number") return null;
  const measureUnit: Record<string, unknown> = { ...unit, id, className: unit.className ?? MEASURE_UNIT_CLASS };
  if (measureUnit.name == null && line.measureUnit.name) measureUnit.name = line.measureUnit.name;
  if (measureUnit.fullName == null && line.measureUnit.fullName) measureUnit.fullName = line.measureUnit.fullName;
  if (measureUnit.code == null && line.measureUnit.code) measureUnit.code = line.measureUnit.code;
  return { ...product, measureUnit };
}

type HeaderArgs = Omit<Parameters<typeof discardInvoiceBody>[0], "number">;

type Compare = { kind: "same" } | { kind: "missing"; missing: SendLine[] } | { kind: "differs" };

/** Совпадает ли документ Quick Resto с группой: комментарий и строки (товар и количество). */
function compareDoc(doc: QrDoc, lines: SendLine[], comment: string): Compare {
  if ((typeof doc.comment === "string" ? doc.comment : "").trim() !== comment.trim()) return { kind: "differs" };
  const used = new Array<boolean>(lines.length).fill(false);
  for (const item of doc.invoiceItems) {
    const productId = isObject(item.product) ? item.product.id : undefined;
    const amount = item.actualAmount;
    const index = lines.findIndex(
      (line, i) =>
        !used[i] &&
        line.productExternalId === productId &&
        typeof amount === "number" &&
        Math.abs(line.quantity - amount) < AMOUNT_EPS,
    );
    if (index < 0) return { kind: "differs" };
    used[index] = true;
  }
  const missing = lines.filter((_, i) => !used[i]);
  return missing.length === 0 ? { kind: "same" } : { kind: "missing", missing };
}

/** Одна отправка одного акта: всё состояние попытки. */
class ActSync {
  private matches: QrDocHeader[] | null = null;
  private products = new Map<number, Record<string, unknown>>();
  private readonly deps: SendDeps;
  private readonly act: ActSnapshot;
  private readonly out: Outcome;
  /** Могла ли прежняя попытка создать документ, о котором мы не знаем. */
  private readonly needLookup: boolean;

  constructor(deps: SendDeps, act: ActSnapshot, out: Outcome, needLookup: boolean) {
    this.deps = deps;
    this.act = act;
    this.out = out;
    this.needLookup = needLookup;
  }

  private key(row: GroupKey): GroupKey {
    return { storeExternalId: row.storeExternalId, reasonExternalId: row.reasonExternalId };
  }

  /**
   * Свой документ группы среди найденных по метке. Неоднозначный ответ (склад не
   * пришёл) — ошибка: акт остаётся «проверить», второй документ не создаётся.
   */
  private async findFor(key: GroupKey): Promise<QrDocHeader | null> {
    if (this.matches === null) {
      const known = new Set(this.act.docs.map((d) => d.qrExternalId).filter((id): id is number => id !== null));
      const found = await this.deps.port.findByMarker(actMarker(this.act.id), this.act.occurredAt - MARKER_WINDOW_MS);
      this.matches = found.filter((doc) => !known.has(doc.id) && doc.deleted !== true);
    }
    const fits = this.matches.filter((doc) => fitsGroup(doc, key)).sort((a, b) => a.id - b.id);
    if (fits.length === 0) {
      if (this.matches.some((doc) => storeIdOf(doc) === null))
        throw new Error("Не удалось сверить акт с Quick Resto — проверим ещё раз");
      return null;
    }
    const [mine, ...duplicates] = fits;
    this.matches = this.matches.filter((doc) => !fits.includes(doc));
    // Лишние черновики той же группы (прежние попытки) — свои, непроведённые: убираем.
    for (const duplicate of duplicates) {
      const fresh = await this.deps.port.read(duplicate.id);
      if (!fresh.deleted && !fresh.processed) await this.deps.port.remove(fresh);
    }
    return mine;
  }

  private async productFor(line: SendLine): Promise<Record<string, unknown>> {
    const cached = this.products.get(line.productExternalId);
    if (cached) return cached;
    const payload = line.productPayload;
    let product =
      isObject(payload) && payload.id === line.productExternalId && typeof payload.className === "string"
        ? withMeasureUnit(payload, line)
        : null;
    if (!product) {
      const className =
        isObject(payload) && typeof payload.className === "string"
          ? payload.className
          : PRODUCT_CLASS_BY_KIND[line.productKind];
      if (!className) throw new Error(`Позиция «${line.productName}»: неизвестный вид товара`);
      product = withMeasureUnit(await this.deps.port.readProduct(className, line.productExternalId), line);
    }
    if (!product)
      throw new Error(`У позиции «${line.productName}» в Quick Resto не указана единица измерения — строку не отправить`);
    this.products.set(line.productExternalId, product);
    return product;
  }

  private async itemBodies(lines: SendLine[]): Promise<object[]> {
    const bodies: object[] = [];
    for (const line of lines) bodies.push(discardItemBody(await this.productFor(line), line.quantity));
    return bodies;
  }

  private headerArgs(key: GroupKey): HeaderArgs {
    const reason = key.reasonExternalId === null ? undefined : this.act.reasons.get(key.reasonExternalId);
    if (key.reasonExternalId === null || !reason)
      throw new Error("Причина списания не найдена — обновите справочник причин Quick Resto");
    const raw =
      isObject(reason.raw) && typeof reason.raw.id === "number"
        ? reason.raw
        : { id: key.reasonExternalId, className: REASON_CLASS, description: reason.title };
    return {
      invoiceDate: this.act.occurredAt,
      reason: { id: key.reasonExternalId, description: reason.title, raw },
      storeExternalId: key.storeExternalId,
      storeTitle: this.act.stores.get(key.storeExternalId) ?? "",
      actId: this.act.id,
      comment: this.act.comment,
    };
  }

  /** Строки по одной, затем проверка числа строк. false — сбой (записан в итог). */
  private async addLines(documentId: number, bodies: object[], expectedTotal: number): Promise<boolean> {
    for (const body of bodies) {
      try {
        await this.deps.port.createItem(documentId, body);
      } catch (error) {
        this.out.fail(error, isAmbiguousQrError(error));
        return false;
      }
    }
    try {
      const doc = await this.deps.port.read(documentId);
      if (doc.invoiceItems.length !== expectedTotal) {
        this.out.fail(new Error("Quick Resto записал не все строки акта — проверим и дошлём"), false);
        return false;
      }
    } catch (error) {
      this.out.fail(error, false);
      return false;
    }
    return true;
  }

  private async createDoc(key: GroupKey, lines: SendLine[]) {
    let bodies: object[];
    let header: HeaderArgs;
    try {
      header = this.headerArgs(key);
      bodies = await this.itemBodies(lines);
    } catch (error) {
      this.out.doc({ ...key, qrExternalId: null, qrNumber: null });
      this.out.fail(error, false);
      return;
    }
    let createStarted = false;
    let created: { id: number; documentNumber: string };
    try {
      created = await withAccountCreateLock(this.act.accountId, async () => {
        const number = await this.deps.port.preinitNumber();
        createStarted = true;
        return this.deps.port.create(discardInvoiceBody({ ...header, number: number || null }));
      });
    } catch (error) {
      // Попытка записана без номера: следующая сначала поищет документ по метке.
      this.out.doc({ ...key, qrExternalId: null, qrNumber: null });
      this.out.fail(error, createStarted && isAmbiguousQrError(error));
      return;
    }
    this.out.doc({ ...key, qrExternalId: created.id, qrNumber: created.documentNumber || null });
    await this.addLines(created.id, bodies, bodies.length);
  }

  /** Документы групп, которых больше нет (правка или удаление акта), — удалить в Quick Resto. */
  async removeVanished(groups: GroupKey[]) {
    const vanished = this.act.docs.filter((row) => !row.deleted && !groups.some((g) => sameGroup(row, g)));
    for (const row of vanished) await this.removeRow(row);
  }

  private async removeRow(row: ActDocRow) {
    const key = this.key(row);
    try {
      let target = row.qrExternalId;
      if (target === null) {
        const found = this.needLookup ? await this.findFor(key) : null;
        if (!found) {
          this.out.doc({ ...key, qrExternalId: null, qrNumber: null, deleted: true });
          return;
        }
        target = found.id;
      }
      const doc = await this.deps.port.read(target);
      if (!doc.deleted) {
        if (doc.processed)
          throw new Error(`Акт ${doc.documentNumber ?? target} уже проведён в Quick Resto — удалить его можно только там`);
        await this.deps.port.remove(doc);
      }
      this.out.doc({ ...key, qrExternalId: target, qrNumber: doc.documentNumber ?? row.qrNumber, deleted: true });
    } catch (error) {
      this.out.doc({ ...key, qrExternalId: row.qrExternalId, qrNumber: row.qrNumber });
      this.out.fail(error, isAmbiguousQrError(error));
    }
  }

  async syncGroup(group: QrDocumentPlan, linesById: Map<string, SendLine>) {
    const key = this.key(group);
    const lines = group.lineIds.map((id) => linesById.get(id) as SendLine);
    const known = this.act.docs.find((row) => !row.deleted && sameGroup(row, key) && row.qrExternalId !== null);
    let documentId = known?.qrExternalId ?? null;
    let number = known?.qrNumber ?? null;

    if (documentId === null && this.needLookup) {
      try {
        const found = await this.findFor(key);
        if (found) {
          documentId = found.id;
          number = typeof found.documentNumber === "string" ? found.documentNumber : null;
          this.out.doc({ ...key, qrExternalId: documentId, qrNumber: number });
        }
      } catch (error) {
        this.out.doc({ ...key, qrExternalId: null, qrNumber: null });
        this.out.fail(error, true);
        return;
      }
    }

    if (documentId !== null) {
      let doc: QrDoc;
      try {
        doc = await this.deps.port.read(documentId);
      } catch (error) {
        this.out.doc({ ...key, qrExternalId: documentId, qrNumber: number });
        this.out.fail(error, false);
        return;
      }
      number = doc.documentNumber ?? number;
      if (doc.deleted) {
        // Удалили в Quick Resto — создаём заново.
        this.out.doc({ ...key, qrExternalId: documentId, qrNumber: number, deleted: true });
      } else if (doc.processed) {
        this.out.doc({ ...key, qrExternalId: documentId, qrNumber: number });
        this.out.fail(new Error(`Акт ${number ?? documentId} уже проведён в Quick Resto — правка в него не попадёт`), false);
        return;
      } else {
        const diff = compareDoc(doc, lines, discardComment(this.act.id, this.act.comment));
        if (diff.kind === "same") {
          this.out.doc({ ...key, qrExternalId: documentId, qrNumber: number });
          return;
        }
        if (diff.kind === "missing") {
          this.out.doc({ ...key, qrExternalId: documentId, qrNumber: number });
          let bodies: object[];
          try {
            bodies = await this.itemBodies(diff.missing);
          } catch (error) {
            this.out.fail(error, false);
            return;
          }
          await this.addLines(documentId, bodies, lines.length);
          return;
        }
        // Правка: черновик пересоздаётся (удалить старый, затем создать новый — иначе при
        // сбое удаления в Quick Resto остались бы оба и провелись бы вместе).
        try {
          await this.deps.port.remove(doc);
        } catch (error) {
          this.out.doc({ ...key, qrExternalId: documentId, qrNumber: number });
          this.out.fail(error, isAmbiguousQrError(error));
          return;
        }
        this.out.doc({ ...key, qrExternalId: documentId, qrNumber: number, deleted: true });
      }
    }

    await this.createDoc(key, lines);
  }
}

async function syncAct(deps: SendDeps, actId: string): Promise<SendResult> {
  const act = await deps.db.loadAct(actId);
  if (!act) throw new Error("Акт не найден");
  if (act.status === "posting" || act.status === "posted") return { status: "pending" };
  if (act.status === "rejected" || act.status === "deleted")
    return { status: "send_failed", error: "Акт удалён или отклонён — отправлять нечего" };
  if (act.status === "pending" && isSynced(act)) return { status: "pending" };

  const revision = act.revision;
  const out = new Outcome();
  const needLookup =
    act.status !== "saved" || act.docs.length > 0 || deps.now() - act.createdAt > FRESH_ACT_MS;
  try {
    const lines = sendLines(act);
    const groups = planGroups(lines);
    const linesById = new Map(lines.map((line) => [line.id, line]));
    const sync = new ActSync(deps, act, out, needLookup);
    await sync.removeVanished(groups);
    for (const group of groups) await sync.syncGroup(group, linesById);
  } catch (error) {
    out.fail(error, false);
  }
  await deps.db.recordSend({ actId, docs: out.docs, status: out.status, error: out.error, revision });
  return out.result();
}

/**
 * Отправить акт в Quick Resto (или дослать недостающее). Повтор по уже отправленному
 * акту в Quick Resto не ходит. Одна операция над актом за раз (`withActLock`).
 */
export function sendStockAct(deps: SendDeps, actId: string): Promise<SendResult> {
  return withActLock(actId, () => syncAct(deps, actId));
}

/**
 * Правка непроведённого акта: черновики Quick Resto приводятся к новым строкам
 * (изменённая группа пересоздаётся, исчезнувшая удаляется, новая создаётся). Та же
 * сверка, что и отправка: правка поднимает ревизию выше записанной.
 */
export function syncStockActEdits(deps: SendDeps, actId: string): Promise<SendResult> {
  return sendStockAct(deps, actId);
}

/**
 * Убрать черновики Quick Resto удалённого или отклонённого акта (`stock_act_delete`,
 * `stock_act_reject`). Документ без номера (исход создания неизвестен) ищется по метке.
 * Проведённый в Quick Resto документ не удаляется — ошибка.
 */
export function removeStockActDrafts(
  deps: SendDeps,
  actId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return withActLock(actId, async () => {
    const act = await deps.db.loadAct(actId);
    if (!act) throw new Error("Акт не найден");
    if (act.status !== "rejected" && act.status !== "deleted")
      return { ok: false as const, error: "Акт не удалён и не отклонён" };
    if (!act.docs.some((row) => !row.deleted)) return { ok: true as const };
    const out = new Outcome();
    await new ActSync(deps, act, out, true).removeVanished([]);
    await deps.db.recordSend({ actId, docs: out.docs, status: out.status, error: out.error, revision: act.revision });
    return out.status === "pending"
      ? { ok: true as const }
      : { ok: false as const, error: out.error ?? "Не удалось удалить акт в Quick Resto" };
  });
}
