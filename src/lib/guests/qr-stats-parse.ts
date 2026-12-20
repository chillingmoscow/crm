/**
 * Статистика клиентов Quick Resto: разбор ответов и решения обработчика без сети и
 * базы (проверяется `qr-stats-parse.test.mts`). Чтение и сохранение — `qr-stats.ts`.
 *
 * Накопления (`crm.customer.accrual/select`, живая проверка 30.11.2026): строка ответа —
 * `{type:"item", object:{…}}`; у операции свой `id` (он и есть ключ операции `tranId`),
 * клиент — `tranOwner.id`, чек — `orderWeb.id` (у ручных начислений чека нет), время —
 * `regTime` (мс), сумма чека — `totalSum`, статус — `result` (APPROVED / CANCELLED).
 * Отмена чека — та же строка со статусом CANCELLED, отдельной строки не появляется.
 * Список отсортирован по id операции по убыванию: новые строки — сверху, но `regTime`
 * у строк с офлайн-касс отстаёт до суток. Поэтому дочитывание останавливается по id.
 */

/** Страница накоплений: 500 строк ≈ 4,5 с (2 000 ≈ 17 с — почти весь 20-секундный предел
 * запроса к Quick Resto); за ход — несколько страниц, пока хватает времени. */
export const PAGE = 500;
/** Раз в неделю накопления перечитываются целиком — ради поздних отмен. */
export const REREAD_EVERY_MS = 7 * 24 * 3600_000;
/** Дочитывание новых строк — не чаще раза в полчаса. */
export const INCREMENTAL_EVERY_MS = 30 * 60_000;
const MAX_PAGE = 5000;
const MAX_ISO_MS = 253402300799999; // 9999-12-31T23:59:59.999Z

export type AccrualRow = {
  tranId: string;
  qrId: number;
  orderId: number;
  regTime: string;
  total: number;
  approved: boolean;
};
export type AccrualPage = {
  /** Сколько строк отдал Quick Resto (сдвиг следующей страницы). */
  fetched: number;
  /** Строки для сохранения: с клиентом, чеком и временем. */
  rows: AccrualRow[];
  /** Строки без клиента, чека, id или времени — не сохраняются. */
  dropped: number;
  /** id последней строки страницы — самой старой: список идёт по id по убыванию. */
  lastId: number | null;
};
export type AccrualState = {
  phase: "backfill" | "incremental";
  offset: number;
  /** Наибольший id операции прочитанных проходов: дочитывание идёт до него. */
  cursorTranId: number | null;
  lastRunAt: string | null;
};
export type AccrualMode = "backfill" | "incremental" | "reread";
export type PageOutcome = "continue" | "close";

function record(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}
function positiveId(v: unknown): number | null {
  if (typeof v === "boolean" || v === null || v === "" || v === undefined)
    return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
function isoFromMs(ms: unknown): string | null {
  return typeof ms === "number" && Number.isFinite(ms) && ms >= 0 && ms <= MAX_ISO_MS
    ? new Date(ms).toISOString()
    : null;
}

/** Страница накоплений. Сломанный ответ (нет списка, больше 5 000 строк) — ошибка:
 * сдвиг прохода по нему считать нельзя. Отдельная непонятная строка — пропуск. */
export function parseAccrualPage(raw: unknown): AccrualPage {
  const top = record(raw);
  if (!top || !Array.isArray(top.ds) || top.ds.length > MAX_PAGE)
    throw Error("Quick Resto не подтвердил страницу накоплений");
  const rows: AccrualRow[] = [];
  let dropped = 0,
    lastId: number | null = null;
  for (const item of top.ds) {
    const wrapper = record(item);
    const row = record(wrapper?.object ?? item);
    const regMs = row?.regTime;
    const id = positiveId(row?.id),
      qrId = positiveId(record(row?.tranOwner)?.id),
      orderId = positiveId(record(row?.orderWeb)?.id),
      regTime = isoFromMs(regMs),
      sum = row?.totalSum;
    if (id !== null) lastId = id;
    if (!row || id === null || qrId === null || orderId === null || regTime === null) {
      dropped++;
      continue;
    }
    const total = typeof sum === "number" && Number.isFinite(sum) ? sum : 0;
    if (Math.abs(total) >= 1e12) {
      dropped++;
      continue;
    }
    rows.push({
      tranId: String(id),
      qrId,
      orderId,
      regTime,
      total,
      approved: row.result === "APPROVED",
    });
  }
  return { fetched: top.ds.length, rows, dropped, lastId };
}

/** Состояние чтения накоплений из `crm_guest_qr_accrual_state`. */
export function parseAccrualState(raw: unknown): AccrualState {
  const s = record(raw);
  const offset = s?.offset;
  if (
    !s ||
    (s.phase !== "backfill" && s.phase !== "incremental") ||
    typeof offset !== "number" ||
    !Number.isSafeInteger(offset) ||
    offset < 0
  )
    throw Error("Не удалось прочитать состояние накоплений Quick Resto");
  const time = (v: unknown) =>
    typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : null;
  return {
    phase: s.phase,
    offset,
    cursorTranId: positiveId(s.cursorTranId),
    lastRunAt: time(s.lastRunAt),
  };
}

/** Какой проход идёт: полный (пока не закончен первый), перечитывание до конца списка
 * (раз в неделю или без курсора) или дочитывание новых строк. Режим не зависит от
 * сдвига: продолжение прохода получает тот же режим, а «пора перечитать» со временем
 * только наступает — дочитывание может стать перечитыванием, обратно — нет. */
export function accrualMode(
  state: AccrualState,
  rereadAt: string | null,
  now: number,
): AccrualMode {
  if (state.phase === "backfill") return "backfill";
  const last = rereadAt ? Date.parse(rereadAt) : NaN;
  if (!state.cursorTranId || !Number.isFinite(last) || now - last >= REREAD_EVERY_MS)
    return "reread";
  return "incremental";
}

/** Пора ли читать: начатый проход продолжается всегда; новое дочитывание — не чаще
 * INCREMENTAL_EVERY_MS. */
export function accrualDue(
  state: AccrualState,
  mode: AccrualMode,
  now: number,
): boolean {
  if (state.offset > 0 || mode !== "incremental") return true;
  const last = state.lastRunAt ? Date.parse(state.lastRunAt) : NaN;
  return !Number.isFinite(last) || now - last >= INCREMENTAL_EVERY_MS;
}

/** Закрывает ли страница проход. Полный проход и перечитывание закрываются только
 * пустой страницей (конец списка подтверждён). Дочитывание — на конце списка или когда
 * последняя строка страницы (самая старая по id) уже была прочитана прошлым проходом
 * (её id не больше курсора): всё ниже — тоже. По regTime останавливаться нельзя: у строк с
 * офлайн-касс он отстаёт, а у касс со спешащими часами убегает вперёд. */
export function accrualPageOutcome(
  mode: AccrualMode,
  page: Pick<AccrualPage, "fetched" | "lastId">,
  count: number,
  cursorTranId: number | null,
): PageOutcome {
  if (page.fetched === 0) return "close";
  if (mode !== "incremental") return "continue";
  if (page.fetched < count) return "close";
  return cursorTranId !== null && page.lastId !== null && page.lastId <= cursorTranId
    ? "close"
    : "continue";
}

/** Дата регистрации из карточки клиента (public API: `createTime` строкой ISO; в
 * бэк-офисе — мс). `undefined` — карточка чужая или не карточка (обработчик записывает
 * клиента без даты, через неделю он снова в очереди); `null` — даты в карточке нет. */
export function parseCustomerCreated(
  raw: unknown,
  id: number,
): string | null | undefined {
  const card = record(raw);
  if (!card || positiveId(card.id) !== id) return undefined;
  const v = card.createTime;
  const ms = typeof v === "string" ? Date.parse(v) : v;
  return isoFromMs(ms);
}

/** Ответ `crm_guest_qr_created_missing`: пачка клиентов. */
export function parseMissingClients(raw: unknown): number[] {
  const r = record(raw);
  if (!r || !Array.isArray(r.ids) || typeof r.remaining !== "number")
    throw Error("Не удалось получить клиентов Quick Resto без даты регистрации");
  return r.ids.map((v) => {
    const id = positiveId(v);
    if (id === null)
      throw Error("Не удалось получить клиентов Quick Resto без даты регистрации");
    return id;
  });
}

/** Чтение одной карточки: дата (или её нет), карточка не та (чужой id, не объект) или
 * Quick Resto ответил 500 и на повтор. */
export type CardRead =
  | { id: number; kind: "card"; createdAt: string | null }
  | { id: number; kind: "unparseable" }
  | { id: number; kind: "missing" };

/** Карточки пачки по одной, пока `keepGoing`. 500 (`readCard` → null) повторяется один раз
 * через `retryMs`: разовый сбой не должен стоить клиенту даты. Сбой чтения (429, таймаут)
 * прерывает пачку — прочитанное возвращается вместе с ошибкой. */
export async function readCards(input: {
  ids: number[];
  readCard: (id: number) => Promise<unknown | null>;
  sleep: (ms: number) => Promise<void>;
  keepGoing: () => boolean;
  retryMs?: number;
}): Promise<{ reads: CardRead[]; error?: unknown }> {
  const reads: CardRead[] = [];
  try {
    for (const id of input.ids) {
      if (!input.keepGoing()) break;
      let card = await input.readCard(id);
      if (card === null) {
        await input.sleep(input.retryMs ?? 1500);
        card = await input.readCard(id);
      }
      if (card === null) {
        reads.push({ id, kind: "missing" });
        continue;
      }
      const createdAt = parseCustomerCreated(card, id);
      reads.push(
        createdAt === undefined
          ? { id, kind: "unparseable" }
          : { id, kind: "card", createdAt },
      );
    }
  } catch (error) {
    return { reads, error };
  }
  return { reads };
}

export type CreatedBatchDecision = {
  rows: { qrId: number; createdAt: string | null }[];
  dated: number;
  unparseable: number;
  missing: number;
  /** Ход — с ошибкой (после записи `rows`). */
  fail: string | null;
};

/** Что записать по пачке карточек.
 * - Карточка с датой или без — пишется как есть.
 * - Не та карточка (Quick Resto ответил, но не карточкой этого клиента) — «дата неизвестна».
 * - 500 и на повтор — «дата неизвестна», если Quick Resto в этом ходе отвечает (`alive`:
 *   справочник групп прочитан). «Без даты» не окончательно: через неделю клиент снова в
 *   очереди (`crm_guest_qr_created_missing`), поэтому разовый сбой стоит недели, а
 *   несуществующий клиент не держит голову очереди. Quick Resto не отвечает или чтение
 *   прервано сбоем — 500 не пишутся, остальное пишется.
 * Пачка, не дочитанная по времени, — не сбой: пишется прочитанное. */
export function decideCreatedBatch(
  reads: CardRead[],
  context: { alive: boolean },
): CreatedBatchDecision {
  const rows: CreatedBatchDecision["rows"] = [];
  let dated = 0,
    unparseable = 0;
  const missing: number[] = [];
  for (const r of reads) {
    if (r.kind === "card") {
      rows.push({ qrId: r.id, createdAt: r.createdAt });
      if (r.createdAt) dated++;
    } else if (r.kind === "unparseable") {
      rows.push({ qrId: r.id, createdAt: null });
      unparseable++;
    } else missing.push(r.id);
  }
  const base = { dated, unparseable, missing: missing.length };
  if (!missing.length) return { rows, ...base, fail: null };
  if (context.alive)
    return {
      rows: [...rows, ...missing.map((qrId) => ({ qrId, createdAt: null }))],
      ...base,
      fail: null,
    };
  return {
    rows,
    ...base,
    fail: `Quick Resto не отвечает — карточки ${missing.length} клиентов не записаны, повторим позже`,
  };
}

/** Одна пачка дат регистрации: карточки, проверка, что Quick Resto отвечает (только если
 * есть 500 и чтение не прервано), решение. `error` — сбой чтения или проверки: после
 * записи `decision.rows` ход завершается им. `truncated` — время кончилось посреди пачки
 * (не сбой). Запасы времени разные: карточки читаются, пока `keepGoing` (до конца хода
 * остаётся несколько секунд), проверка — пока `canCheck` (почти до конца хода), поэтому
 * обрезанная по времени пачка всё равно проверяется и её 500 записываются без даты, а не
 * остаются в голове очереди. Не осталось времени и на проверку — Quick Resto не
 * спрашиваем: 500 не пишутся, пачка недочитанная, не сбой. */
export async function runCreatedBatch(input: {
  ids: number[];
  readCard: (id: number) => Promise<unknown | null>;
  sleep: (ms: number) => Promise<void>;
  keepGoing: () => boolean;
  /** Успеваем ли проверить, что Quick Resto отвечает. */
  canCheck: () => boolean;
  checkAlive: () => Promise<unknown>;
  retryMs?: number;
}): Promise<{ decision: CreatedBatchDecision; error?: unknown; truncated: boolean }> {
  const { reads, error } = await readCards(input);
  const hasMissing = error === undefined && reads.some((r) => r.kind === "missing");
  const late = hasMissing && !input.canCheck();
  let alive = false,
    outage: unknown;
  if (hasMissing && !late)
    try {
      await input.checkAlive();
      alive = true;
    } catch (e) {
      outage = e;
    }
  const failure = error !== undefined ? error : outage;
  return {
    decision: decideCreatedBatch(
      late ? reads.filter((r) => r.kind !== "missing") : reads,
      { alive },
    ),
    ...(failure !== undefined ? { error: failure } : {}),
    truncated: late || reads.length < input.ids.length,
  };
}

export type AccrualSave = {
  offset: number;
  fetched: number;
  rows: AccrualRow[];
  last: boolean;
  /** Строк за весь проход — только на закрывающей странице. */
  passRows: number | null;
};

/** Страницы одного хода по контракту `crm_guest_qr_accruals_save`: каждая страница
 * сохраняется со своим `start`; полный проход и перечитывание закрываются пустой
 * страницей после последней (`fetched=0`, `passRows` = сдвиг); дочитывание — на своей
 * последней странице. `keepGoing` решает, начинать ли следующую страницу (время хода);
 * незакрытый проход продолжит следующий ход с сохранённого сдвига. */
export async function advanceAccruals(input: {
  state: AccrualState;
  mode: AccrualMode;
  readPage: (start: number, count: number) => Promise<unknown>;
  save: (page: AccrualSave) => Promise<void>;
  /** Начинать ли следующую страницу; `pages` — сколько уже прочитано за ход. */
  keepGoing: (pages: number) => boolean;
}) {
  let offset = input.state.offset;
  const result = { pages: 0, rows: 0, closed: false, closedEmpty: false };
  while (input.keepGoing(result.pages)) {
    const count = PAGE;
    const page = parseAccrualPage(await input.readPage(offset, count));
    const last =
      accrualPageOutcome(input.mode, page, count, input.state.cursorTranId) === "close";
    const passRows = offset + page.fetched;
    await input.save({
      offset,
      fetched: page.fetched,
      rows: page.rows,
      last,
      passRows: last ? passRows : null,
    });
    result.pages++;
    result.rows += page.fetched;
    if (last) {
      result.closed = true;
      result.closedEmpty = page.fetched === 0;
      break;
    }
    offset = passRows;
  }
  return result;
}
