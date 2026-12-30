/**
 * Отправка акта списания, приготовления или переработки в Quick Resto черновиками и правка этих черновиков.
 *
 * Акт списания пишется одним документом Quick Resto («АС…») на пару «склад, причина»
 * (`planQrDocuments`), акт приготовления — одним документом («ПР…») на склад: причины у
 * него нет, склад расхода и выхода один (`cookingInvoiceBody`); расход по техкарте Quick
 * Resto считает сам по строкам выхода. Акт переработки — одним документом («АП…») на
 * категорию шаблона: ушедшее и строка результата. Порт Quick Resto — своего вида (`portFor`).
 * Отправка — сверка «что должно быть» с тем, что уже есть:
 *  - документ уже известен (`stock_act_qr_docs.qr_external_id`) — читаем его и
 *    сравниваем строки: совпало — не трогаем, не хватает строк — дописываем, иначе
 *    (правка) — удаляем и создаём заново;
 *  - живого документа у группы нет — всегда сначала ищем по метке `(Sheerly <код>)` в
 *    комментарии и только потом создаём: прошлая попытка могла создать документ и не
 *    записать его (таймаут, сбой записи итога, остановка процесса при выкатке);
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
import { docNumber } from "../../format/number.ts";
import { planQrDocuments, type QrDocumentPlan } from "./plan.ts";
import {
  actMarker,
  categoryNote,
  commentNote,
  cookingInvoiceBody,
  cookingItemBody,
  discardComment,
  discardInvoiceBody,
  discardItemBody,
  processingComment,
  processingInvoiceBody,
  processingItemBody,
  PROCESSING_RESULT_CLASS,
} from "./qr-body.ts";
import {
  actInScope,
  isAmbiguousQrError,
  qrErrorText,
  refreshJournalQuietly,
  refreshSuppliesQuietly,
  stockActKind,
  withAccountCreateLock,
  withActLock,
  type ActDocRow,
  type ActFollowUp,
  type ActLineRow,
  type ActScope,
  type ActSnapshot,
  type ActsStore,
  type QrDoc,
  type QrDocHeader,
  type QrPort,
  type SendDocRecord,
  type StockActKind,
} from "./ports.ts";
import {
  SUPPLY_HEADER_ERROR,
  SUPPLY_PAID_ERROR,
  SUPPLY_SUM_ERROR,
  supplyHeaderBody,
  supplyHeaderMatches,
  supplyItemBody,
  supplyLineMatches,
  supplySumsMatch,
  type SupplyMoneyLine,
} from "./supply-doc.ts";

export type { QrPort, StockActKind } from "./ports.ts";

/**
 * `portFor(kind)` — клиент Quick Resto для актов этого вида. `scope` — аккаунт и
 * заведение, к которым привязаны порты: акт другого заведения не отправляется и не
 * правится («Акт не найден»). `followUp` — обновление журнала после удаления черновиков.
 */
export type SendDeps = {
  db: ActsStore;
  portFor: (kind: StockActKind) => QrPort;
  now: () => number;
  scope: ActScope;
  followUp?: ActFollowUp;
};

/** Порт Quick Resto для вида этого акта. */
export function portForAct(deps: Pick<SendDeps, "portFor">, act: { kind: string }): QrPort {
  return deps.portFor(stockActKind(act.kind));
}

/** Акт для операции с Quick Resto: только своего аккаунта и заведения. */
export async function loadScopedAct(deps: Pick<SendDeps, "db" | "scope">, actId: string): Promise<ActSnapshot | null> {
  const act = await deps.db.loadAct(actId);
  return act && actInScope(act, deps.scope) ? act : null;
}

type SendStatus = "pending" | "send_failed" | "send_unknown";
export type SendResult = { status: SendStatus; error?: string };

const MEASURE_UNIT_CLASS = "ru.edgex.quickresto.modules.core.dictionaries.measureunits.MeasureUnit";
const REASON_CLASS = "ru.edgex.quickresto.modules.core.dictionaries.orderdiscardreasons.OrderDiscardReason";
const PRODUCT_CLASS_BY_KIND: Record<string, string> = {
  ingredient: "ru.edgex.quickresto.modules.warehouse.nomenclature.singleproduct.SingleProduct",
  semi_finished: "ru.edgex.quickresto.modules.warehouse.nomenclature.semiproduct.SemiProduct",
  dish: "ru.edgex.quickresto.modules.warehouse.nomenclature.dish.Dish",
  modifier: "ru.edgex.quickresto.modules.warehouse.nomenclature.mods.Modifier",
};

/** Окно поиска по метке: дата документа = дата акта. */
const MARKER_WINDOW_MS = 10 * 60_000;
/** Насколько назад акт можно датировать (`stock_act_save` — год), с запасом. */
const MAX_BACKDATE_MS = 370 * 24 * 60 * 60_000;
/** Дата документа совпадает с датой акта до минуты. */
const DATE_EPS_MS = 60_000;
/** Количество в Quick Resto — с точностью до тысячной. */
const AMOUNT_EPS = 0.0005;

const STATUS_RANK: Record<SendStatus, number> = { pending: 0, send_failed: 1, send_unknown: 2 };

/** Итог одной отправки: документы для `record_send`, худший статус и первая ошибка. */
class Outcome {
  docs: SendDocRecord[] = [];
  status: SendStatus = "pending";
  error: string | null = null;
  /** Повторять бесполезно: ждём человека. */
  hold = false;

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

  /** Quick Resto записал накладную не так: сама она не исправится. */
  failHeld(message: string) {
    this.fail(new Error(message), false);
    this.hold = true;
  }

  result(): SendResult {
    return this.status === "pending" ? { status: "pending" } : { status: this.status, error: this.error ?? undefined };
  }
}

type GroupKey = { storeExternalId: number; reasonExternalId: number | null; groupKey?: string };

type GroupRef = Omit<GroupKey, "groupKey"> & { groupKey?: string | null };

function sameGroup(a: GroupRef, b: GroupRef) {
  return (
    a.storeExternalId === b.storeExternalId &&
    a.reasonExternalId === b.reasonExternalId &&
    (a.groupKey ?? null) === (b.groupKey ?? null)
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isSynced(act: ActSnapshot) {
  return act.qrSyncedRevision !== null && act.qrSyncedRevision >= act.revision;
}

function refId(value: unknown): number | null {
  return isObject(value) && typeof value.id === "number" ? value.id : null;
}

/** Ушедшее или результат переработки — по классу строки Quick Resto. */
export function itemRole(item: QrDoc["invoiceItems"][number]): "out" | "in" {
  return item.className === PROCESSING_RESULT_CLASS ? "in" : "out";
}

/** Причина документа; undefined — поле не пришло (сравнивать нечем). */
function reasonIdOf(doc: QrDocHeader): number | null | undefined {
  if (!("discardReason" in doc)) return undefined;
  const reason = doc.discardReason;
  if (reason === null || reason === undefined) return null;
  return isObject(reason) && typeof reason.id === "number" ? reason.id : undefined;
}

/**
 * Причина группы для Quick Resto: объект из справочника (`stock_discard_reasons.raw`),
 * а если справочник ещё без него — ссылка `{id, className, description}`.
 */
export function qrReason(
  act: ActSnapshot,
  reasonExternalId: number | null,
): { id: number; description: string; raw: unknown } {
  const reason = reasonExternalId === null ? undefined : act.reasons.get(reasonExternalId);
  if (reasonExternalId === null || !reason)
    throw new Error("Причина списания не найдена — обновите справочник причин Quick Resto");
  const raw =
    isObject(reason.raw) && typeof reason.raw.id === "number"
      ? reason.raw
      : { id: reasonExternalId, className: REASON_CLASS, description: reason.title };
  return { id: reasonExternalId, description: reason.title, raw };
}

/** Класс товара строки в Quick Resto: из объекта каталога, иначе по виду позиции. */
export function productClassOf(line: Pick<ActLineRow, "productPayload" | "productKind">): string | null {
  const payload = line.productPayload;
  if (isObject(payload) && typeof payload.className === "string") return payload.className;
  return PRODUCT_CLASS_BY_KIND[line.productKind] ?? null;
}

/** Строки акта, проверенные для отправки. */
type SendLine = ActLineRow & { productExternalId: number; storeExternalId: number };

/** Что можно приготовить: полуфабрикат или блюдо (у ингредиента техкарты нет). */
const COOKABLE_KINDS = new Set(["semi_finished", "dish"]);

function sendLines(act: ActSnapshot, kind: StockActKind): SendLine[] {
  if (act.lines.length === 0) throw new Error("В акте нет позиций");
  return act.lines.map((line) => {
    if (line.productExternalId === null)
      throw new Error(`Позиция «${line.productName}» не связана с Quick Resto — синхронизируйте номенклатуру`);
    if (line.storeExternalId === null)
      throw new Error(`Для позиции «${line.productName}» не настроен склад — обратитесь к управляющему`);
    if (kind === "processing" && (!line.groupKey || line.productKind !== "ingredient"))
      throw new Error(`Позиция «${line.productName}» не подходит к шаблону переработки — исправьте акт`);
    if (kind === "supply" && line.productKind !== "ingredient")
      throw new Error(`Позиция «${line.productName}» — не ингредиент: в накладную её не внести`);
    if (kind === "supply" && (line.amountCents == null || line.vatRate == null))
      throw new Error(`У позиции «${line.productName}» нет суммы — откройте накладную и сохраните ещё раз`);
    if (kind === "cooking" && !COOKABLE_KINDS.has(line.productKind))
      throw new Error(`Позиция «${line.productName}» — не полуфабрикат или блюдо: приготовить её нельзя`);
    return line as SendLine;
  });
}

/**
 * Группы документов: у списания — склад и причина, у приготовления и накладной — только склад, у
 * переработки — склад «откуда» и категория (строка результата идёт к своей категории).
 */
function planGroups(lines: SendLine[], kind: StockActKind): QrDocumentPlan[] {
  const from = new Map(lines.filter((l) => l.role !== "in").map((l) => [l.groupKey, l.storeExternalId]));
  return planQrDocuments(
    lines.map((line) => ({
      id: line.id,
      productExternalId: line.productExternalId,
      productClass: PRODUCT_CLASS_BY_KIND[line.productKind] ?? "",
      measureUnitId: line.measureUnit.id ?? 0,
      quantity: line.quantity,
      reasonExternalId: kind === "writeoff" ? line.reasonExternalId : null,
      storeExternalId: (kind === "processing" ? from.get(line.groupKey) : undefined) ?? line.storeExternalId,
      groupKey: kind === "processing" ? line.groupKey : null,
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

/** Шапка документа группы без номера: номер берётся в очереди создания. */
type HeaderBody = (number: string) => object;

type Compare = { kind: "same" } | { kind: "missing"; missing: SendLine[] } | { kind: "differs" };

/** Дата документа, мс: back-office отдаёт число, публичный API — ISO; null — поле не пришло. */
function invoiceDateOf(doc: QrDocHeader): number | null {
  const raw: unknown = doc.invoiceDate;
  const ms = typeof raw === "number" ? raw : typeof raw === "string" ? Date.parse(raw) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
}

/** Строки накладной для сверки денег. */
export function supplyMoneyLines(lines: ActLineRow[]): SupplyMoneyLine[] {
  return lines.map((line) => ({
    productExternalId: line.productExternalId,
    quantity: line.quantity,
    amountCents: line.amountCents ?? 0,
    vatRate: line.vatRate ?? 0,
  }));
}

/** Накладная в Quick Resto — та же: поставщик, номер, склад и деньги. */
export function supplyDocMatches(doc: QrDoc, act: ActSnapshot, lines: ActLineRow[]): boolean {
  return supplyHeaderFits(doc, act, lines) && supplySumsMatch(doc, supplyMoneyLines(lines));
}

function supplyHeaderFits(doc: QrDoc, act: ActSnapshot, lines: ActLineRow[]): boolean {
  return (
    act.supply !== undefined &&
    supplyHeaderMatches(doc, {
      supplierExternalId: act.supply.supplierExternalId,
      number: act.supply.number,
      storeExternalId: lines[0]?.storeExternalId ?? 0,
    })
  );
}

/**
 * Совпадает ли документ Quick Resto с группой: дата, комментарий и строки (товар, количество, роль);
 * у накладной ещё поставщик, номер и деньги — иначе исправленная цена до Quick Resto не дошла бы.
 */
function compareDoc(doc: QrDoc, lines: SendLine[], comment: string, act: ActSnapshot, kind: StockActKind): Compare {
  const { occurredAt } = act;
  if (kind === "supply" && !supplyHeaderFits(doc, act, lines)) return { kind: "differs" };
  const date = invoiceDateOf(doc);
  if (date !== null && Math.abs(date - occurredAt) >= DATE_EPS_MS) return { kind: "differs" };
  if (commentNote(typeof doc.comment === "string" ? doc.comment : "") !== commentNote(comment)) return { kind: "differs" };
  const used = new Array<boolean>(lines.length).fill(false);
  for (const item of doc.invoiceItems) {
    const productId = isObject(item.product) ? item.product.id : undefined;
    const amount = item.actualAmount;
    const index = lines.findIndex(
      (line, i) =>
        !used[i] &&
        line.productExternalId === productId &&
        (kind !== "processing" || line.role === itemRole(item)) &&
        typeof amount === "number" &&
        Math.abs(line.quantity - amount) < AMOUNT_EPS &&
        (kind !== "supply" || supplyLineMatches(item, supplyMoneyLines([line])[0])),
    );
    if (index < 0) return { kind: "differs" };
    used[index] = true;
  }
  const missing = lines.filter((_, i) => !used[i]);
  if (missing.length > 0) return { kind: "missing", missing };
  return kind !== "supply" || supplySumsMatch(doc, supplyMoneyLines(lines)) ? { kind: "same" } : { kind: "differs" };
}

/** Одна отправка одного акта: всё состояние попытки. */
class ActSync {
  private matches: QrDocHeader[] | null = null;
  private products = new Map<number, Record<string, unknown>>();
  private readonly deps: SendDeps;
  private readonly port: QrPort;
  private readonly kind: StockActKind;
  private readonly act: ActSnapshot;
  private readonly out: Outcome;
  /** Все группы, к которым может относиться найденный документ: план и строки базы. */
  private readonly keys: GroupKey[];
  /** Даты черновиков, которые правка удалила: журнал их месяца мог их запомнить. */
  readonly removedDates: number[] = [];

  constructor(deps: SendDeps, act: ActSnapshot, out: Outcome, planned: GroupKey[]) {
    this.deps = deps;
    this.kind = stockActKind(act.kind);
    this.port = deps.portFor(this.kind);
    this.act = act;
    this.out = out;
    this.keys = [...planned];
    for (const row of act.docs) if (!this.keys.some((k) => sameGroup(k, row))) this.keys.push(this.key(row));
  }

  private noteRemoved(doc: QrDocHeader) {
    const date = invoiceDateOf(doc);
    if (date !== null) this.removedDates.push(date);
  }

  private key(row: GroupRef): GroupKey {
    return {
      storeExternalId: row.storeExternalId,
      reasonExternalId: row.reasonExternalId,
      ...(row.groupKey ? { groupKey: row.groupKey } : {}),
    };
  }

  /** Склад документа, по которому узнаём группу; null — поле не пришло. */
  private storeIdOf(doc: QrDocHeader): number | null {
    return refId(this.kind === "processing" ? doc.fromStore : doc.store);
  }

  private commentFor(key: GroupKey): string {
    return this.kind === "processing"
      ? processingComment(this.act.id, key.groupKey ?? "", this.act.comment)
      : discardComment(this.act.id, this.act.comment);
  }

  private fitsGroup(doc: QrDocHeader, key: GroupKey): boolean {
    if (this.storeIdOf(doc) !== key.storeExternalId) return false;
    if (this.kind === "processing")
      return typeof doc.comment === "string" && commentNote(doc.comment).startsWith(categoryNote(key.groupKey ?? ""));
    const reason = reasonIdOf(doc);
    return reason === undefined || reason === key.reasonExternalId;
  }

  /**
   * Документы с меткой акта, о которых база не знает. Если причина в ответе `select` не
   * пришла, а на том же складе у акта несколько причин, причина дочитывается `read`;
   * не пришла и там — ошибка (иначе документ одной группы забрала бы другая).
   */
  private async loadMatches(): Promise<QrDocHeader[]> {
    if (this.matches !== null) return this.matches;
    const known = new Set(this.act.docs.map((d) => d.qrExternalId).filter((id): id is number => id !== null));
    // Исход прежнего создания неизвестен, а акт с тех пор правили — дату могли сменить, поэтому
    // ищем по всем датам, какие у акта могли быть.
    const { occurredAt, createdAt, revision } = this.act;
    const anyDate = revision > 1 && this.act.docs.some((d) => d.qrExternalId === null && !d.deleted);
    const found = await this.port.findByMarker(
      actMarker(this.act.id),
      (anyDate ? Math.min(occurredAt, createdAt - MAX_BACKDATE_MS) : occurredAt) - MARKER_WINDOW_MS,
      (anyDate ? Math.max(occurredAt, this.deps.now()) : occurredAt) + MARKER_WINDOW_MS,
    );
    const matches: QrDocHeader[] = [];
    for (const doc of found) {
      if (known.has(doc.id) || doc.deleted === true) continue;
      const store = this.storeIdOf(doc);
      const sharedStore = this.kind !== "processing" && store !== null && this.keys.filter((k) => k.storeExternalId === store).length > 1;
      if (sharedStore && reasonIdOf(doc) === undefined) {
        const full = await this.port.read(doc.id);
        if (full.deleted) continue;
        if (reasonIdOf(full) === undefined)
          throw new Error("Не удалось сверить акт с Quick Resto — проверим ещё раз");
        matches.push(full);
        continue;
      }
      matches.push(doc);
    }
    this.matches = matches;
    return matches;
  }

  /**
   * Свой документ группы среди найденных по метке (найденный забирается: второй раз не
   * отдаётся). Неоднозначный ответ (склад не пришёл) — ошибка: акт остаётся
   * «проверить», второй документ не создаётся.
   */
  private async findFor(key: GroupKey): Promise<QrDocHeader | null> {
    await this.loadMatches();
    if (this.matches === null) return null;
    const fits = this.matches.filter((doc) => this.fitsGroup(doc, key)).sort((a, b) => a.id - b.id);
    if (fits.length === 0) {
      if (this.matches.some((doc) => this.storeIdOf(doc) === null))
        throw new Error("Не удалось сверить акт с Quick Resto — проверим ещё раз");
      return null;
    }
    const [mine, ...duplicates] = fits;
    this.matches = this.matches.filter((doc) => !fits.includes(doc));
    // Лишние черновики той же группы (прежние попытки) — свои, непроведённые: убираем.
    for (const duplicate of duplicates) {
      const fresh = await this.port.read(duplicate.id);
      if (!fresh.deleted && !fresh.processed) await this.port.remove(fresh);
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
      product = withMeasureUnit(await this.port.readProduct(className, line.productExternalId), line);
    }
    if (!product)
      throw new Error(`У позиции «${line.productName}» в Quick Resto не указана единица измерения — строку не отправить`);
    this.products.set(line.productExternalId, product);
    return product;
  }

  private async itemBodies(lines: SendLine[]): Promise<object[]> {
    const bodies: object[] = [];
    for (const line of lines) {
      const product = await this.productFor(line);
      if (this.kind === "supply") {
        const vatId = this.act.supply?.vatIds.get(line.vatRate ?? 0);
        if (vatId === undefined)
          throw new Error(`Ставки НДС ${line.vatRate} % нет в Quick Resto — обновите справочники и сохраните накладную ещё раз`);
        const money = { quantity: line.quantity, amountCents: line.amountCents ?? 0, vatRate: line.vatRate ?? 0 };
        bodies.push(supplyItemBody(product, money, vatId));
        continue;
      }
      bodies.push(
        this.kind === "processing"
          ? processingItemBody(product, line.quantity, line.role ?? "out")
          : (this.kind === "cooking" ? cookingItemBody : discardItemBody)(product, line.quantity),
      );
    }
    return bodies;
  }

  /** Склад «куда» группы переработки — у строки результата. */
  private targetStore(lines: SendLine[]): number {
    const result = lines.find((line) => line.role === "in");
    if (!result) throw new Error("В акте нет результата переработки — откройте акт и сохраните ещё раз");
    return result.storeExternalId;
  }

  private headerBody(key: GroupKey, lines: SendLine[]): HeaderBody {
    if (this.kind === "processing") {
      const store = (externalId: number) => ({ externalId, title: this.act.stores.get(externalId) ?? "" });
      const toStore = store(this.targetStore(lines));
      return (number) =>
        processingInvoiceBody({
          number,
          invoiceDate: this.act.occurredAt,
          fromStore: store(key.storeExternalId),
          toStore,
          actId: this.act.id,
          category: key.groupKey ?? "",
          comment: this.act.comment,
        });
    }
    const common = {
      invoiceDate: this.act.occurredAt,
      storeExternalId: key.storeExternalId,
      storeTitle: this.act.stores.get(key.storeExternalId) ?? "",
      actId: this.act.id,
      comment: this.act.comment,
    };
    if (this.kind === "supply") {
      const { supply } = this.act;
      if (!supply?.supplierClass) throw new Error("Поставщика нет в справочнике — обновите список поставщиков");
      const supplier = { externalId: Number(supply.supplierExternalId), className: supply.supplierClass };
      return (number) => supplyHeaderBody({ ...common, number, supplier });
    }
    if (this.kind === "cooking") return (number) => cookingInvoiceBody({ ...common, number });
    const reason = qrReason(this.act, key.reasonExternalId);
    return (number) => discardInvoiceBody({ ...common, reason, number: number || null });
  }

  /**
   * Строки по одной, затем проверка числа строк, у накладной — и денег: Quick Resto записал другую
   * сумму — черновик убираем, чтобы его не провели там с чужой ценой. false — сбой (записан в итог).
   */
  private async addLines(key: GroupKey, documentId: number, bodies: object[], lines: SendLine[]): Promise<boolean> {
    for (const body of bodies) {
      try {
        await this.port.createItem(documentId, body);
      } catch (error) {
        this.out.fail(error, isAmbiguousQrError(error));
        return false;
      }
    }
    try {
      const doc = await this.port.read(documentId);
      if (doc.invoiceItems.length !== lines.length) {
        this.out.fail(new Error("Quick Resto записал не все строки акта — проверим и дошлём"), false);
        return false;
      }
      if (this.kind === "supply" && !supplyDocMatches(doc, this.act, lines)) {
        this.out.failHeld(supplyHeaderFits(doc, this.act, lines) ? SUPPLY_SUM_ERROR : SUPPLY_HEADER_ERROR);
        await this.removeDraft(doc);
        this.out.doc({ ...key, qrExternalId: documentId, qrNumber: doc.documentNumber ?? null, deleted: true });
        return false;
      }
    } catch (error) {
      this.out.fail(error, false);
      return false;
    }
    return true;
  }

  /** Удалить черновик. `doc` прочитан только что: зеркало об отметке оплаты могло ещё не знать. */
  private async removeDraft(doc: QrDoc) {
    if (this.kind === "supply" && doc.paid === true) throw new Error(SUPPLY_PAID_ERROR);
    await this.port.remove(doc);
  }

  private async createDoc(key: GroupKey, lines: SendLine[]) {
    let bodies: object[];
    let header: HeaderBody;
    try {
      header = this.headerBody(key, lines);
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
        // У накладной номер — из бумаги; Quick Resto даёт его, только когда в бумаге номера нет.
        const number = this.act.supply?.number || (await this.port.preinitNumber());
        // Приготовлению и переработке номер обязателен (без него Quick Resto не проверялся).
        if (this.kind !== "writeoff" && !number) throw new Error("Quick Resto не выдал номер акта — попробуем ещё раз");
        createStarted = true;
        return this.port.create(header(number));
      });
    } catch (error) {
      // Попытка записана без номера: следующая сначала поищет документ по метке.
      this.out.doc({ ...key, qrExternalId: null, qrNumber: null });
      this.out.fail(error, createStarted && isAmbiguousQrError(error));
      return;
    }
    this.out.doc({ ...key, qrExternalId: created.id, qrNumber: created.documentNumber || null });
    await this.addLines(key, created.id, bodies, lines);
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
        const found = await this.findFor(key);
        if (!found) {
          this.out.doc({ ...key, qrExternalId: null, qrNumber: null, deleted: true });
          return;
        }
        target = found.id;
      }
      const doc = await this.port.read(target);
      if (!doc.deleted) {
        if (doc.processed)
          throw new Error(`Акт ${docNumber(doc.documentNumber ?? target)} уже проведён в Quick Resto — удалить его можно только там`);
        await this.removeDraft(doc);
        this.noteRemoved(doc);
      }
      this.out.doc({ ...key, qrExternalId: target, qrNumber: doc.documentNumber ?? row.qrNumber, deleted: true });
    } catch (error) {
      this.out.doc({ ...key, qrExternalId: row.qrExternalId, qrNumber: row.qrNumber });
      this.out.fail(error, isAmbiguousQrError(error));
    }
  }

  /**
   * Довести известный документ группы до строк акта. done — группа решена (или сбой
   * записан в итог); free — документа больше нет (удалён в Quick Resto или удалён нами
   * для пересоздания), нужен другой.
   */
  private async useDoc(key: GroupKey, lines: SendLine[], documentId: number, knownNumber: string | null) {
    let doc: QrDoc;
    try {
      doc = await this.port.read(documentId);
    } catch (error) {
      this.out.doc({ ...key, qrExternalId: documentId, qrNumber: knownNumber });
      this.out.fail(error, false);
      return "done" as const;
    }
    const number = doc.documentNumber ?? knownNumber;
    if (doc.deleted) {
      this.out.doc({ ...key, qrExternalId: documentId, qrNumber: number, deleted: true });
      return "free" as const;
    }
    if (doc.processed) {
      this.out.doc({ ...key, qrExternalId: documentId, qrNumber: number });
      this.out.fail(new Error(`Акт ${docNumber(number ?? documentId)} уже проведён в Quick Resto — правка в него не попадёт`), false);
      return "done" as const;
    }
    // Шаблону сменили склад «куда»: шапка документа уже не та — пересоздаём.
    const moved = this.kind === "processing" && refId(doc.store) !== this.targetStore(lines);
    const diff: Compare = moved
      ? { kind: "differs" }
      : compareDoc(doc, lines, this.commentFor(key), this.act, this.kind);
    if (diff.kind === "same") {
      this.out.doc({ ...key, qrExternalId: documentId, qrNumber: number });
      return "done" as const;
    }
    if (diff.kind === "missing") {
      this.out.doc({ ...key, qrExternalId: documentId, qrNumber: number });
      let bodies: object[];
      try {
        bodies = await this.itemBodies(diff.missing);
      } catch (error) {
        this.out.fail(error, false);
        return "done" as const;
      }
      await this.addLines(key, documentId, bodies, lines);
      return "done" as const;
    }
    // Правка: черновик пересоздаётся (удалить старый, затем создать новый — иначе при
    // сбое удаления в Quick Resto остались бы оба и провелись бы вместе).
    try {
      await this.removeDraft(doc);
    } catch (error) {
      this.out.doc({ ...key, qrExternalId: documentId, qrNumber: number });
      this.out.fail(error, isAmbiguousQrError(error));
      return "done" as const;
    }
    this.out.doc({ ...key, qrExternalId: documentId, qrNumber: number, deleted: true });
    this.noteRemoved(doc);
    return "free" as const;
  }

  /**
   * Группа плана. Пока у группы нет живого документа, перед созданием всегда ищем по
   * метке: прошлая попытка могла создать документ и не успеть его записать (сбой записи
   * итога, остановка процесса при выкатке) — в том числе после «удалить старый → создать
   * новый» при правке.
   */
  async syncGroup(group: QrDocumentPlan, linesById: Map<string, SendLine>) {
    const key = this.key(group);
    const lines = group.lineIds.map((id) => linesById.get(id) as SendLine);
    const [known, ...extra] = this.act.docs
      .filter((row) => !row.deleted && sameGroup(row, key) && row.qrExternalId !== null)
      .sort((a, b) => (a.qrExternalId as number) - (b.qrExternalId as number));
    // Лишние известные черновики той же группы (как и найденные по метке дубли) — свои,
    // непроведённые: убираем, иначе они провелись бы вместе с актом.
    for (const row of extra) await this.removeRow(row);
    let documentId = known?.qrExternalId ?? null;
    let number = known?.qrNumber ?? null;
    for (;;) {
      if (documentId === null) {
        try {
          const found = await this.findFor(key);
          if (!found) break;
          documentId = found.id;
          number = typeof found.documentNumber === "string" ? found.documentNumber : null;
          this.out.doc({ ...key, qrExternalId: documentId, qrNumber: number });
        } catch (error) {
          this.out.doc({ ...key, qrExternalId: null, qrNumber: null });
          this.out.fail(error, true);
          return;
        }
      }
      // Найденный документ забран из списка поиска, поэтому цикл конечен.
      if ((await this.useDoc(key, lines, documentId, number)) === "done") return;
      documentId = null;
      number = null;
    }
    await this.createDoc(key, lines);
  }
}

async function syncAct(deps: SendDeps, actId: string): Promise<SendResult> {
  const act = await loadScopedAct(deps, actId);
  if (!act) throw new Error("Акт не найден");
  if (act.status === "posting" || act.status === "posted") return { status: "pending" };
  if (act.status === "rejected" || act.status === "deleted")
    return { status: "send_failed", error: "Акт удалён или отклонён — отправлять нечего" };
  if (act.status === "pending" && isSynced(act)) return { status: "pending" };

  const revision = act.revision;
  const out = new Outcome();
  let moved: number[] = [];
  try {
    const kind = stockActKind(act.kind);
    const lines = sendLines(act, kind);
    const groups = planGroups(lines, kind);
    const linesById = new Map(lines.map((line) => [line.id, line]));
    const sync = new ActSync(deps, act, out, groups);
    await sync.removeVanished(groups);
    for (const group of groups) await sync.syncGroup(group, linesById);
    moved = sync.removedDates.filter((date) => Math.abs(date - act.occurredAt) >= DATE_EPS_MS);
  } catch (error) {
    out.fail(error, false);
  }
  await deps.db.recordSend({ actId, docs: out.docs, status: out.status, error: out.error, revision, ...(out.hold ? { hold: true } : {}) });
  // Дату передвинули: журнал прежнего месяца иначе помнил бы удалённый черновик.
  if (moved.length > 0 && act.kind === "writeoff") await refreshJournalQuietly(deps.followUp, deps.scope, moved);
  if (act.kind === "supply" && out.docs.length > 0) await refreshSuppliesQuietly(deps.followUp, deps.scope);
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
 * Накладную отметили оплаченной прямо в Quick Resto — спрашиваем до правки, удаления и отклонения,
 * чтобы отказать сразу. Quick Resto не ответил — не мешаем: перед удалением черновика проверка повторится.
 */
export async function isSupplyPaidInQr(deps: SendDeps, actId: string): Promise<boolean> {
  try {
    const act = await loadScopedAct(deps, actId);
    if (act?.kind !== "supply") return false;
    const port = portForAct(deps, act);
    for (const row of act.docs) {
      if (row.deleted || row.qrExternalId === null) continue;
      const doc = await port.read(row.qrExternalId);
      if (!doc.deleted && doc.paid === true) return true;
    }
  } catch (error) {
    console.error("[supplies] отметка оплаты не проверена:", error instanceof Error ? error.message : error);
  }
  return false;
}

/**
 * Убрать черновики Quick Resto удалённого или отклонённого акта (`stock_act_delete`,
 * `stock_act_reject`). Документ без номера (исход создания неизвестен) ищется по метке.
 * Проведённый в Quick Resto документ не удаляется — ошибка. Удалённый документ списания
 * мог уже попасть в журнал «Списаний» черновиком — журнал обновляется
 * (`followUp.refreshJournal`); приготовления и переработки в журнале нет.
 */
export function removeStockActDrafts(
  deps: SendDeps,
  actId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return withActLock(actId, async () => {
    const act = await loadScopedAct(deps, actId);
    if (!act) throw new Error("Акт не найден");
    if (act.status !== "rejected" && act.status !== "deleted")
      return { ok: false as const, error: "Акт не удалён и не отклонён" };
    if (!act.docs.some((row) => !row.deleted)) return { ok: true as const };
    const out = new Outcome();
    await new ActSync(deps, act, out, []).removeVanished([]);
    await deps.db.recordSend({ actId, docs: out.docs, status: out.status, error: out.error, revision: act.revision });
    // Приготовления в журнале «Списаний» нет.
    if (act.kind === "writeoff" && out.docs.some((d) => d.deleted && d.qrExternalId !== null))
      await refreshJournalQuietly(deps.followUp, deps.scope, [act.occurredAt]);
    if (act.kind === "supply") await refreshSuppliesQuietly(deps.followUp, deps.scope);
    return out.status === "pending"
      ? { ok: true as const }
      : { ok: false as const, error: out.error ?? "Не удалось удалить акт в Quick Resto" };
  });
}
