import "server-only";

// Статистика клиентов Quick Resto: полоса 11 обработчика /api/cron/sales-shifts.
// За ход берёт одно заведение (crm_guest_qr_next_venue, по очереди) и:
//   1. накопления бонусов — страницами по списку всех клиентов: сначала полный проход до
//      пустой страницы, потом дочитывание новых строк до курсора и раз в неделю
//      перечитывание списка целиком (поздние отмены чеков);
//   2. даты регистрации — карточки клиентов, которых ещё не читали, пачками;
//   3. стол и время чеков истории — полные чеки, пачками (check-times.ts);
//   4. привязка чеков к резервам по столу за последнюю неделю (только база).
// Только чтение Quick Resto. Положение прохода хранит база (467): обрыв, таймаут или
// ответ 429 не теряют прочитанного — следующий ход продолжает с того же места. В журнал
// и логи — только числа и наши тексты, без данных клиентов.

import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb, type LooseDb } from "@/lib/supabase/loose";
import { financeSource } from "@/lib/sales/finance-source";
import { addDays, businessDate } from "@/lib/sales/time";
import { SalesRateLimitError } from "@/lib/sales/rate-limit";
import { QuickRestoRateLimitError } from "@/lib/integrations/quickresto/client";
import {
  accrualDue,
  accrualMode,
  advanceAccruals,
  parseAccrualState,
  parseMissingClients,
  runCreatedBatch,
} from "./qr-stats-parse";
import { readCheckTimes } from "./check-times";

const TURN_MS = 25_000;
/** Новую страницу накоплений (500 строк ≈ 4,5 с, на дальних сдвигах дольше) начинаем,
 * только если до конца хода остаётся столько. */
const PAGE_ROOM_MS = 7_000;
/** Не больше страниц за ход: оставить время датам регистрации. */
const MAX_PAGES = 4;
/** Клиентов за один вызов карточек (≈ 0,5 с на клиента с паузой между запросами). */
const CREATED_BATCH = 20;
/** Карточки читаем, пока до конца хода больше этого; проверку, что Quick Resto отвечает
 * (по 500 в пачке), — пока больше `CHECK_ROOM_MS`: обрезанная пачка успевает проверку. */
const CARD_ROOM_MS = 3_000;
const CHECK_ROOM_MS = 500;
const RATE_LIMIT_DEFAULT_MS = 60_000;

type PickedVenue = {
  venueId: string;
  accountId: string;
  provider: string;
  timezone: string;
  dayStartHour: number;
  rereadAt: string | null;
};
type Source = Awaited<ReturnType<typeof financeSource>>["source"];
type Counts = {
  pages: number;
  rows: number;
  passDone: boolean;
  /** Карточек с датой регистрации. */
  dated: number;
  /** Записано без даты: даты в карточке нет, карточка не та, клиента нет. */
  unknown: number;
  /** Из них — карточка не того клиента или не карточка. */
  unparseable: number;
  /** Чеков истории с дочитанными столом и временем. */
  checkTimes: number;
  /** Из чеков, которых в Quick Resto нет: записаны пустыми. */
  checkTimesEmpty: number;
  /** С чужим id в ответе: обработаны как пустые. */
  checkTimesBroken: number;
  /** Чтение упало не по 429 (таймаут, 400, битый ответ): обработаны как пустые. */
  checkTimesFailed: number;
  /** Новых привязок чеков к резервам по столу за неделю. */
  checkLinks: number;
};

export type GuestQrStatsTurn =
  | { idle: true }
  | ({ idle: false; error?: string } & Counts);

async function rpc<T>(db: LooseDb, fn: string, args: Record<string, unknown>) {
  const r = await db.rpc(fn, args);
  if (r.error) throw Error(r.error.message);
  return r.data as T;
}

const isRateLimit = (e: unknown) =>
  e instanceof SalesRateLimitError || e instanceof QuickRestoRateLimitError;

/** Общая пауза подключения после 429: другие полосы её тоже соблюдают. Прежнюю, более
 * длинную паузу не сокращаем. Две записи вместо `or`: прод-PostgREST 12.2 ломается на
 * PATCH с `or`. */
async function pauseProvider(db: LooseDb, accountId: string, ms: number) {
  const until = new Date(Date.now() + ms).toISOString();
  for (const query of [
    db
      .from("sales_settings")
      .update({ provider_retry_at: until })
      .eq("account_id", accountId)
      .is("provider_retry_at", null),
    db
      .from("sales_settings")
      .update({ provider_retry_at: until })
      .eq("account_id", accountId)
      .lt("provider_retry_at", until),
  ]) {
    const { error } = await query;
    if (error)
      console.error("[guest-qr-stats] не удалось записать паузу Quick Resto:", error.message);
  }
}

/** Накопления: страницы, пока проход не закрыт или не вышло время хода. */
async function readAccruals(
  db: LooseDb,
  source: Source,
  venue: PickedVenue,
  deadline: number,
  counts: Counts,
) {
  const state = parseAccrualState(
    await rpc(db, "crm_guest_qr_accrual_state", { p_venue: venue.venueId }),
  );
  const mode = accrualMode(state, venue.rereadAt, Date.now());
  if (!accrualDue(state, mode, Date.now())) return;
  const done = await advanceAccruals({
    state,
    mode,
    readPage: (start, count) => source.accrualPage(start, count),
    save: (page) =>
      rpc(db, "crm_guest_qr_accruals_save", {
        p_venue: venue.venueId,
        p_offset: page.offset,
        p_fetched: page.fetched,
        p_rows: page.rows,
        p_last: page.last,
        ...(page.passRows === null ? {} : { p_pass_rows: page.passRows }),
      }).then(() => {
        counts.pages++;
        counts.rows += page.fetched;
      }),
    keepGoing: (pages) => pages < MAX_PAGES && Date.now() + PAGE_ROOM_MS <= deadline,
  });
  counts.passDone = done.closed;
  // Перечитывание дошло до конца списка — следующее через неделю. Не записалось — не
  // страшно: следующий проход просто снова прочитает список целиком.
  if (mode === "reread" && done.closedEmpty)
    await rpc(db, "crm_guest_qr_accrual_reread_done", { p_venue: venue.venueId });
}

/** Даты регистрации: карточки клиентов, которых ещё не читали, до конца хода. Правила
 * записи пачки — `decideCreatedBatch`. */
async function readCreated(
  db: LooseDb,
  source: Source,
  venue: PickedVenue,
  deadline: number,
  counts: Counts,
) {
  while (Date.now() < deadline - CARD_ROOM_MS) {
    const ids = parseMissingClients(
      await rpc(db, "crm_guest_qr_created_missing", {
        p_venue: venue.venueId,
        p_limit: CREATED_BATCH,
      }),
    );
    if (!ids.length) return;
    const { decision, error, truncated } = await runCreatedBatch({
      ids,
      readCard: (id) => source.customer(id),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      keepGoing: () => Date.now() < deadline - CARD_ROOM_MS,
      canCheck: () => Date.now() < deadline - CHECK_ROOM_MS,
      checkAlive: () => source.guestGroups(),
    });
    if (decision.rows.length) {
      const saved = await rpc<{ saved?: number; unknown?: number }>(
        db,
        "crm_guest_qr_created_save",
        { p_venue: venue.venueId, p_rows: decision.rows },
      );
      counts.dated += Number(saved?.saved ?? 0) - Number(saved?.unknown ?? 0);
      counts.unknown += Number(saved?.unknown ?? 0);
      counts.unparseable += decision.unparseable;
    }
    if (decision.unparseable)
      console.error(
        `[guest-qr-stats] заведение ${venue.venueId}: карточек не того клиента — ${decision.unparseable}, записаны без даты`,
      );
    // Сбой чтения или проверки (в том числе 429 — по нему ставится пауза).
    if (error !== undefined) throw error;
    if (decision.fail) throw Error(decision.fail);
    // Время кончилось посреди пачки — не сбой: прочитанное записано.
    if (truncated) return;
  }
}

export async function processGuestQrStats(
  input: { budgetMs?: number } = {},
): Promise<GuestQrStatsTurn> {
  const deadline = Date.now() + (input.budgetMs ?? TURN_MS);
  const db = asLooseDb(createAdminClient());
  const picked = await db.rpc("crm_guest_qr_next_venue");
  if (picked.error)
    throw Error("Не удалось выбрать заведение для статистики клиентов Quick Resto");
  const venue = picked.data as PickedVenue | null;
  if (!venue) return { idle: true };

  const counts: Counts = { pages: 0, rows: 0, passDone: false, dated: 0, unknown: 0, unparseable: 0, checkTimes: 0, checkTimesEmpty: 0, checkTimesBroken: 0, checkTimesFailed: 0, checkLinks: 0 };
  const errors: string[] = [];
  let pauseMs: number | null = null;
  const fail = (e: unknown, fallback: string) => {
    if (isRateLimit(e))
      pauseMs = e instanceof SalesRateLimitError ? e.retryAfterMs : RATE_LIMIT_DEFAULT_MS;
    errors.push(e instanceof Error && e.message ? e.message : fallback);
  };
  let source: Source | null = null;
  try {
    ({ source } = await financeSource({
      account_id: venue.accountId,
      venue_id: venue.venueId,
      business_date: businessDate(new Date(), venue.timezone, venue.dayStartHour),
      request: { timezone: venue.timezone, dayStartHour: venue.dayStartHour },
      provider: venue.provider,
    }));
  } catch (e) {
    fail(e, "Не удалось проверить подключение Quick Resto");
  }
  // Накопления и даты регистрации — отдельно: сбой одного (таймаут страницы, сломанная
  // карточка) не мешает другому. 429 — общая пауза: после него Quick Resto не трогаем.
  if (source) {
    try {
      await readAccruals(db, source, venue, deadline, counts);
    } catch (e) {
      fail(e, "Не удалось прочитать накопления Quick Resto");
    }
    if (pauseMs === null)
      try {
        await readCreated(db, source, venue, deadline, counts);
      } catch (e) {
        fail(e, "Не удалось прочитать даты регистрации клиентов Quick Resto");
      }
  }
  // Стол и время — только если за ход не было ни одной ошибки.
  if (source && errors.length === 0)
    try {
      await readCheckTimes(db, source, venue, deadline, counts, { isRateLimit });
    } catch (e) {
      fail(e, "Не удалось прочитать стол и время чеков Quick Resto");
    }
  // Привязка по столу за последнюю неделю — только база, поэтому и после сбоя Quick Resto:
  // резерв, который закрыли после публикации дня, получает свои чеки, даже если задача
  // продаж этого дня больше не повторится.
  try {
    const today = businessDate(new Date(), venue.timezone, venue.dayStartHour);
    const linked = await rpc<number>(db, "crm_guest_checks_link", {
      p_venue: venue.venueId,
      p_from: addDays(today, -7),
      p_to: today,
    });
    counts.checkLinks += Number(linked) || 0;
  } catch (e) {
    fail(e, "Не удалось привязать чеки к резервам");
  }
  if (pauseMs !== null) await pauseProvider(db, venue.accountId, pauseMs);
  const error = errors.length ? errors.join("; ") : undefined;
  if (error)
    console.error(`[guest-qr-stats] заведение ${venue.venueId}${pauseMs !== null ? " (пауза)" : ""}:`, error);
  if (!error && counts.pages === 0 && counts.dated + counts.unknown + counts.checkTimes + counts.checkTimesEmpty + counts.checkTimesBroken + counts.checkTimesFailed + counts.checkLinks === 0)
    return { idle: true };
  return { idle: false, ...counts, ...(error ? { error } : {}) };
}
