/**
 * Порты отправки и проведения актов: Quick Resto (`QrPort`) и база (`ActsStore`,
 * `ActCommands`) — интерфейсы, чтобы логику send/post/reconcile проверять тестами
 * без сети и Supabase. Настоящие реализации — `runtime.ts` (только сервер).
 *
 * Без импортов из `@/...` и без рантайм-зависимостей: node:test импортирует файл напрямую.
 */
import type {
  QuickRestoWarehouseInvoice,
  QuickRestoWarehouseInvoiceWithItems,
} from "../../integrations/quickresto/client.ts";
import type { CookingDocComponent } from "./cooking.ts";

/** Вид акта, который ходит в Quick Resto: у каждого свой модуль документов и свой порт. */
export type StockActKind = "writeoff" | "cooking" | "processing" | "supply";

/** Вид акта из `stock_acts.kind`; незнакомый вид в Quick Resto не ходит. */
export function stockActKind(kind: string): StockActKind {
  if (kind === "writeoff" || kind === "cooking" || kind === "processing" || kind === "supply") return kind;
  throw new Error("Акт этого вида пока не отправляется в Quick Resto");
}

/** Шапка акта Quick Resto (back-office `read`/`select`, без строк). */
export type QrDocHeader = QuickRestoWarehouseInvoice;

/**
 * Строка расхода акта приготовления (`items.cooking.components/select`, считает Quick
 * Resto): расход в единицах компонента и его остаток на складе расхода на дату акта.
 */
export type QrCookingComponent = CookingDocComponent;

/**
 * Акт со строками. У приготовления `invoiceItems` — выход, `components` — расход по
 * техкарте (заполняет порт приготовления; пустой — у позиции нет техкарты; null — Quick
 * Resto отдал расход, который не удалось разобрать: проверить состав нельзя). У переработки
 * `invoiceItems` — и ушедшее, и результат: их различает `className` строки (`itemRole`).
 */
export type QrDoc = QuickRestoWarehouseInvoiceWithItems & { components?: QrCookingComponent[] | null };

/**
 * Клиент Quick Resto для одного вида актов, уже привязанный к подключению аккаунта и
 * поясу заведения. `updateCustomer` и `restoreSpecial` есть только у порта списания, у
 * остальных — отказ «Только для списания»: корреспондента у них нет.
 */
export type QrPort = {
  /** Следующий номер «АС…» / «ПР…» / «АП…» (не резервируется — см. `withAccountCreateLock`). */
  preinitNumber(): Promise<string>;
  create(body: object): Promise<{ id: number; documentNumber: string }>;
  /**
   * Добавить строку. Ответ — только id: что Quick Resto записал все строки, отправка
   * проверяет следующим `read` (по числу строк), остатки читаются оттуда же.
   */
  createItem(documentId: number, body: object): Promise<{ id: number }>;
  /** Шапка (с достоверным `deleted`) и строки. */
  read(documentId: number): Promise<QrDoc>;
  /**
   * Все неудалённые акты с меткой акта (`actMarker`) в комментарии и датой от `since` до `till`
   * (мс). Если поиск не смог пройти окно целиком — бросает, а не отвечает «нет».
   */
  findByMarker(marker: string, since: number, till: number): Promise<QrDocHeader[]>;
  updateCustomer(
    document: QrDocHeader,
    employee: { externalId: number; shortName: string },
  ): Promise<void>;
  /** Вернуть корреспондента «Особый» с причиной (`document` — свежий `read`). */
  restoreSpecial(
    document: QrDocHeader,
    reason: { id: number; description: string; raw: unknown },
  ): Promise<void>;
  /**
   * Отметить накладную оплаченной или снять отметку (null); `document` — свежий `read`. Только у
   * накладной. Запись подтверждает повторное чтение (`supply-payment.ts`).
   */
  setPayment(document: QrDocHeader, payment: { paidAt: number; accountId: number } | null): Promise<void>;
  process(documentId: number): Promise<void>;
  unprocess(documentId: number): Promise<void>;
  /** `document` — свежий `read`. */
  remove(document: QrDocHeader): Promise<void>;
  /** Карточка товара номенклатуры: объект для строки, когда в каталоге его нет, и «Метод списания». */
  readProduct(className: string, id: number): Promise<unknown>;
  /**
   * Строки техкарты полуфабриката, блюда или модификатора как есть (пусто — техкарты нет); для
   * расчёта расхода их разбирает `parseRouteCardRows`.
   */
  routeCard(productClassName: string, productId: number): Promise<unknown[]>;
};

/**
 * Аккаунт и заведение, к которым привязаны клиент Quick Resto (`QrPort`: подключение
 * аккаунта, пояс заведения) и вызов. Акт другого заведения через такие зависимости не
 * трогается: Quick Resto меняется раньше команд базы, которые сами проверяют заведение.
 */
export type ActScope = { accountId: string; venueId: string };

/** Акт принадлежит этому аккаунту и заведению. */
export function actInScope(act: { accountId: string; venueId: string }, scope: ActScope): boolean {
  return act.accountId === scope.accountId && act.venueId === scope.venueId;
}

export type PostedInfo = {
  accountId: string;
  venueId: string;
  actId: string;
  qrExternalIds: number[];
  /** Дата акта (мс): акт прошлого месяца обновляет журнал того месяца. */
  occurredAt: number;
  payerPool: PayerPool | null;
  /** manager — провёл ответственный в Sheerly; quickresto — провели прямо в Quick Resto. */
  source: "manager" | "quickresto";
};

/** Что сделать после смены состояния акта в Quick Resto. */
export type ActFollowUp = {
  /** После проведения: обновить месяц журнала «Списаний», пересчитать удержание. */
  afterPosted(info: PostedInfo): Promise<string | null>;
  /**
   * Акт в Quick Resto изменился без проведения (отмена проведения, удаление черновиков —
   * нами или прямо в Quick Resto): журнал «Списаний» и расчёт удержания иначе считали бы
   * его по старому состоянию до следующей синхронизации. `dates` — даты акта (мс): прошлые
   * месяцы сами не обновляются, их ставим в очередь отдельно.
   */
  refreshJournal(scope: ActScope, dates: number[]): Promise<void>;
  /** Накладная в Quick Resto изменилась: список накладных перечитает источник. */
  refreshSupplies?(scope: ActScope): Promise<void>;
};

/** Чтение накладных — тоже подсказка: наша накладная видна в списке и без него. */
export async function refreshSuppliesQuietly(followUp: ActFollowUp | undefined, scope: ActScope): Promise<void> {
  try {
    await followUp?.refreshSupplies?.(scope);
  } catch (error) {
    console.error("[stock-acts] чтение накладных:", error instanceof Error ? error.message : error);
  }
}

/** Обновление журнала — подсказка, не часть действия: сбой не роняет то, что уже сделано. */
export async function refreshJournalQuietly(
  followUp: ActFollowUp | undefined,
  scope: ActScope,
  dates: number[],
): Promise<void> {
  if (!followUp) return;
  try {
    await followUp.refreshJournal(scope, dates);
  } catch (error) {
    console.error("[stock-acts] обновление журнала списаний:", error instanceof Error ? error.message : error);
  }
}

export type ActStatus =
  | "saved"
  | "send_failed"
  | "send_unknown"
  | "pending"
  | "posting"
  | "posted"
  | "rejected"
  | "deleted";

export type PayerPool = "shared" | "department" | "personal" | "excluded";

export type ActLineRow = {
  id: string;
  position: number;
  productId: string;
  productName: string;
  /** `ingredients.external_id` числом; null — позиция без связи с Quick Resto. */
  productExternalId: number | null;
  /** `ingredients.kind`: ingredient | semi_finished | dish. */
  productKind: string;
  /** `ingredients.raw_payload` — объект товара из каталога Quick Resto. */
  productPayload: unknown;
  /** Единица из колонок каталога (`measure_unit_*`). */
  measureUnit: { id: number | null; name: string | null; fullName: string | null; code: string | null };
  quantity: number;
  reasonExternalId: number | null;
  storeExternalId: number | null;
  /** Переработка: `out` — ушло, `in` — результат. */
  role?: "out" | "in";
  /** Переработка: категория шаблона — на неё свой документ Quick Resto. */
  groupKey?: string | null;
  /** Накладная: сумма строки с НДС и ставка. */
  amountCents?: number | null;
  vatRate?: number | null;
};

export type ActDocRow = {
  id: string;
  storeExternalId: number;
  reasonExternalId: number | null;
  qrExternalId: number | null;
  qrNumber: string | null;
  groupKey?: string | null;
  processed: boolean;
  deleted: boolean;
};

export type ActSnapshot = {
  id: string;
  accountId: string;
  venueId: string;
  kind: string;
  status: ActStatus;
  revision: number;
  qrSyncedRevision: number | null;
  comment: string | null;
  /** Мс. Дата акта в Quick Resto (`invoiceDate`). */
  occurredAt: number;
  createdAt: number;
  updatedAt: number;
  payerPool: PayerPool | null;
  payerKey: string | null;
  /** `last_error`: у «Проводится» и «Проведён» — незавершённое проведение или его отмена. */
  lastError: string | null;
  /** Переработка: провести, как только акт дойдёт до Quick Resto (`auto_post_by`). */
  autoPost?: boolean;
  lines: ActLineRow[];
  docs: ActDocRow[];
  /** Причины заведения: внешний id → название и объект причины из справочника. */
  reasons: Map<number, { title: string; raw: unknown }>;
  /** Склады аккаунта: внешний id → название. */
  stores: Map<number, string>;
  /** Накладная: поставщик, номер из бумаги (пусто — «Без номера») и ставки НДС: значение → id Quick Resto. */
  supply?: {
    supplierExternalId: string;
    supplierName: string;
    supplierClass: string | null;
    number: string;
    vatIds: Map<number, number>;
  };
  /** Накладная: сумма в Quick Resto не сошлась — фоновая сверка её не повторяет, ждём человека. */
  sendHold?: boolean;
};

/** Элемент `p_docs` для `stock_act_record_send`. */
export type SendDocRecord = {
  storeExternalId: number;
  reasonExternalId: number | null;
  qrExternalId: number | null;
  qrNumber: string | null;
  groupKey?: string;
  processed?: boolean;
  deleted?: boolean;
};

/** Акт в списке фоновой сверки. */
export type ReconcileActBrief = {
  id: string;
  status: ActStatus;
  revision: number;
  qrSyncedRevision: number | null;
  updatedAt: number;
  /** Переработка, которую проводит не человек, а сам акт. */
  autoPost?: boolean;
  /** Накладная ждёт человека: сумма в Quick Resto не сошлась. */
  sendHold?: boolean;
  /** Проведённая накладная, которую чтение Quick Resto видит непроведённой или пропавшей. */
  recheck?: boolean;
};

/** Чтение и служебная запись актов (admin-клиент). */
export type ActsStore = {
  loadAct(actId: string): Promise<ActSnapshot | null>;
  /** `public.stock_act_record_send`: итог отправки, `revision` — записанная в Quick Resto ревизия. */
  recordSend(input: {
    actId: string;
    docs: SendDocRecord[];
    status: "pending" | "send_failed" | "send_unknown";
    error: string | null;
    revision: number;
    /** Накладная: повторять бесполезно, ждём человека. */
    hold?: boolean;
  }): Promise<void>;
  markDocProcessed(docId: string): Promise<void>;
  /**
   * Перед отменой проведения документа: отметка снимается раньше, чем проведение в Quick Resto.
   * Прервётся посередине — повтор перечитает документ, а не поверит старой отметке.
   */
  markDocUnprocessed(docId: string): Promise<void>;
  /** Человек отменяет проведение: сам акт больше не проводится, даже если отмена не закончится. */
  stopAutoPost(actId: string): Promise<void>;
  /**
   * `last_error` акта в этом статусе: частичный сбой проведения («Проводится») или его
   * отмены («Проведён» — такой акт фоновая сверка сверяет с Quick Resto).
   */
  setLastError(actId: string, status: "posting" | "posted", error: string): Promise<void>;
  loadEmployee(
    accountId: string,
    employeeId: string,
  ): Promise<{ quickrestoId: number | null; name: string } | null>;
};

/** Служебные записи фоновой сверки (без пользователя; журнал — от «Системы»). */
export type ReconcileStore = ActsStore & {
  /** Акты заведения, которым может понадобиться сверка, досылка или удаление черновиков. */
  listReconcileActs(venueId: string): Promise<ReconcileActBrief[]>;
  /** Все документы проведены прямо в Quick Resto → «Проведён». false — акт уже изменился. */
  markPostedFromQr(act: ActSnapshot): Promise<boolean>;
  /** Все документы удалены прямо в Quick Resto → «Удалён». */
  markDeletedFromQr(act: ActSnapshot): Promise<boolean>;
  /** Часть документов удалили в Quick Resto: отметить и сбросить синхронизацию (дослать заново). */
  markDocsGoneInQr(act: ActSnapshot, docIds: string[]): Promise<boolean>;
  /** «Проведён» с незавершённой отменой: в Quick Resto проведение снято везде → «Ждёт проведения». */
  markUnpostedFromQr(act: ActSnapshot): Promise<boolean>;
  /** «Проведён» с ошибкой отмены, а в Quick Resto всё проведено: ошибка больше не нужна. */
  clearLastError(act: ActSnapshot): Promise<boolean>;
};

/** Ответ `stock_act_mark_posting`. */
export type MarkPostingResult = {
  id: string;
  revision: number;
  kind: string;
  /** null — профиль автора удалён. */
  createdBy: string | null;
  payerPool: PayerPool | null;
  payerKey: string | null;
  docs: Array<{
    id: string;
    qrExternalId: number | null;
    qrNumber: string | null;
    storeExternalId: number;
    reasonExternalId: number | null;
    processed: boolean;
  }>;
};

/** «Кто платит», выбранный при проведении. */
export type PayerChoice = { pool: PayerPool; key: string | null };

/**
 * Команды проведения. Обычно — RPC 526 под сессией того, кто проводит; у переработки,
 * которая проводится сама, — серверные `stock_act_autopost_*` (533). Бросают текст базы.
 */
export type ActCommands = {
  /**
   * Начать проведение. `payer` записывается той же командой после проверок проведения:
   * отказ (ревизия, неотправленная правка) плательщика не меняет.
   */
  markPosting(actId: string, revision: number, payer?: PayerChoice | null): Promise<MarkPostingResult>;
  markPosted(actId: string): Promise<void>;
  markUnposted(actId: string): Promise<void>;
  /** Накладная: можно ли отменить проведение (оплата, связанный расход) — до изменений в Quick Resto. */
  checkUnpost?(actId: string): Promise<void>;
};

// ---------------------------------------------------------------------------
// Блокировки
// ---------------------------------------------------------------------------

type LockTails = Map<string, Promise<void>>;

/**
 * Очередь по ключу внутри процесса. Хранится в `globalThis`: Next может собрать
 * модуль в несколько бандлов (маршрут cron и server actions), а очередь должна
 * быть одна на процесс.
 *
 * Ограничение: это блокировка одного процесса. Приложение на проде — один
 * контейнер (Coolify), поэтому её хватает; при нескольких экземплярах нужна
 * блокировка в базе.
 */
function keyedQueue(name: string) {
  const root = globalThis as typeof globalThis & { __sheerlyStockActLocks?: Map<string, LockTails> };
  root.__sheerlyStockActLocks ??= new Map();
  let tails = root.__sheerlyStockActLocks.get(name);
  if (!tails) {
    tails = new Map();
    root.__sheerlyStockActLocks.set(name, tails);
  }
  const queue = tails;
  return async function run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = queue.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => mine);
    queue.set(key, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (queue.get(key) === tail) queue.delete(key);
    }
  };
}

/** Одна операция над актом за раз (отправка, правка, проведение, удаление черновиков). */
export const withActLock = keyedQueue("act");

/**
 * Номер «АС…» / «ПР…» и создание акта — по одному на аккаунт. `preinit` Quick Resto номер
 * не резервирует: два создания подряд без очереди получили бы один номер.
 */
export const withAccountCreateLock = keyedQueue("account-create");

// ---------------------------------------------------------------------------
// Ошибки Quick Resto
// ---------------------------------------------------------------------------

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "");
}

/** Коды, при которых запрос до Quick Resto точно не дошёл. */
const UNDELIVERED_CODES = /\((ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT)\)/;
/** Соединение оборвалось, когда ответ уже читали: запрос Quick Resto получил. */
const CUT_SHORT = /^(terminated|(this|the) operation was aborted|aborted)/i;

/**
 * Исход записи неизвестен: таймаут, обрыв после отправки или 5xx шлюза — Quick
 * Resto мог записать. Такую запись не повторяют вслепую: сначала ищут по метке.
 */
export function isAmbiguousQrError(error: unknown): boolean {
  const m = messageOf(error);
  if (/timed out/i.test(m) || CUT_SHORT.test(m)) return true;
  if (/не удалось соединиться/i.test(m)) return !UNDELIVERED_CODES.test(m);
  return /Quick Resto вернул ошибку 5\d\d/.test(m);
}

/** Текст сбоя Quick Resto для человека (по-русски). */
export function qrErrorText(error: unknown): string {
  const m = messageOf(error).trim();
  if (/timed out/i.test(m) || CUT_SHORT.test(m)) return "Quick Resto не ответил вовремя";
  if (/не удалось соединиться/i.test(m)) return "Нет связи с Quick Resto";
  if (/back-office (auth failed|access denied)/i.test(m))
    return "Нет доступа к Quick Resto — проверьте подключение в настройках интеграции";
  if (/[а-яё]/i.test(m)) return m.slice(0, 300);
  return "Quick Resto отклонил запись";
}

export function errorMessage(error: unknown, fallback: string): string {
  const m = messageOf(error).trim();
  return m || fallback;
}

/** Ожидание состояния документа: первое чтение сразу, дальше — с паузой. */
export async function readUntil(
  read: () => Promise<QrDoc>,
  done: (doc: QrDoc) => boolean,
  options: { attempts: number; delayMs: number; sleep: (ms: number) => Promise<void> },
): Promise<QrDoc> {
  let doc = await read();
  for (let i = 1; i < options.attempts && !done(doc); i += 1) {
    await options.sleep(options.delayMs);
    doc = await read();
  }
  return doc;
}

export const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
