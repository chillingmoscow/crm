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
 * у строк с офлайн-касс отстаёт до суток.
 */

/** Страница полного прохода и перечитывания: 1 000 строк ≈ 9 с; 2 000 ≈ 17 с — почти
 * весь 20-секундный предел запроса к Quick Resto. */
export const FULL_PAGE = 1000;
/** Страница дочитывания: за полчаса новых строк единицы. */
export const INCREMENTAL_PAGE = 250;
/** Запас дочитывания ниже курсора: строки с офлайн-касс приходят со старым regTime. */
export const OVERLAP_MS = 2 * 24 * 3600_000;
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
  /** regTime последней строки страницы (самой старой по id), мс. */
  lastRegTimeMs: number | null;
};
export type AccrualState = {
  phase: "backfill" | "incremental";
  offset: number;
  cursor: string | null;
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
    lastRegTimeMs: number | null = null;
  for (const item of top.ds) {
    const wrapper = record(item);
    const row = record(wrapper?.object ?? item);
    const regMs = row?.regTime;
    if (typeof regMs === "number" && Number.isFinite(regMs)) lastRegTimeMs = regMs;
    const id = positiveId(row?.id),
      qrId = positiveId(record(row?.tranOwner)?.id),
      orderId = positiveId(record(row?.orderWeb)?.id),
      regTime = isoFromMs(regMs),
      sum = row?.totalSum;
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
  return { fetched: top.ds.length, rows, dropped, lastRegTimeMs };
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
    cursor: time(s.cursor),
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
  if (!state.cursor || !Number.isFinite(last) || now - last >= REREAD_EVERY_MS)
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

export function accrualPageSize(mode: AccrualMode) {
  return mode === "incremental" ? INCREMENTAL_PAGE : FULL_PAGE;
}

/** Закрывает ли страница проход. Полный проход и перечитывание закрываются только
 * пустой страницей (конец списка подтверждён). Дочитывание — на конце списка или когда
 * последняя строка страницы (самая старая по id) старше курсора с запасом: всё ниже —
 * строки, прочитанные прошлыми проходами. */
export function accrualPageOutcome(
  mode: AccrualMode,
  page: Pick<AccrualPage, "fetched" | "lastRegTimeMs">,
  count: number,
  cursor: string | null,
): PageOutcome {
  if (page.fetched === 0) return "close";
  if (mode !== "incremental") return "continue";
  if (page.fetched < count) return "close";
  const cursorMs = cursor ? Date.parse(cursor) : NaN;
  if (!Number.isFinite(cursorMs)) return "continue";
  return page.lastRegTimeMs !== null && page.lastRegTimeMs < cursorMs - OVERLAP_MS
    ? "close"
    : "continue";
}

/** Дата регистрации из карточки клиента (public API: `createTime` строкой ISO; в
 * бэк-офисе — мс). `undefined` — карточка чужая или не карточка: не сохранять,
 * перечитать позже; `null` — даты в карточке нет. */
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

/** Ответ `crm_guest_qr_created_missing`. */
export function parseMissingClients(raw: unknown): number[] {
  const r = record(raw);
  if (!r || !Array.isArray(r.ids))
    throw Error("Не удалось получить клиентов Quick Resto без даты регистрации");
  return r.ids.map((v) => {
    const id = positiveId(v);
    if (id === null)
      throw Error("Не удалось получить клиентов Quick Resto без даты регистрации");
    return id;
  });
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
  keepGoing: () => boolean;
}) {
  let offset = input.state.offset;
  const result = { pages: 0, rows: 0, closed: false, closedEmpty: false };
  while (input.keepGoing()) {
    const count = accrualPageSize(input.mode);
    const page = parseAccrualPage(await input.readPage(offset, count));
    const last =
      accrualPageOutcome(input.mode, page, count, input.state.cursor) === "close";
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
