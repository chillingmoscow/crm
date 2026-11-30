import "server-only";

// Статистика клиентов Quick Resto: полоса 11 обработчика /api/cron/sales-shifts.
// За ход берёт одно заведение (crm_guest_qr_next_venue, по очереди) и:
//   1. накопления бонусов — страницами по списку всех клиентов: сначала полный проход до
//      пустой страницы, потом дочитывание новых строк до курсора и раз в неделю
//      перечитывание списка целиком (поздние отмены чеков);
//   2. даты регистрации — карточки клиентов, которых ещё не читали, пачками.
// Только чтение Quick Resto. Положение прохода хранит база (467): обрыв, таймаут или
// ответ 429 не теряют прочитанного — следующий ход продолжает с того же места. В журнал
// и логи — только числа и наши тексты, без данных клиентов.

import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb, type LooseDb } from "@/lib/supabase/loose";
import { financeSource } from "@/lib/sales/finance-source";
import { businessDate } from "@/lib/sales/time";
import { SalesRateLimitError } from "@/lib/sales/rate-limit";
import { QuickRestoRateLimitError } from "@/lib/integrations/quickresto/client";
import {
  accrualDue,
  accrualMode,
  advanceAccruals,
  parseAccrualState,
  parseCustomerCreated,
  parseMissingClients,
} from "./qr-stats-parse";

const TURN_MS = 25_000;
/** Новую страницу накоплений начинаем, только если до конца хода хватит на медленный
 * ответ: страница 1 000 строк ≈ 9 с, предел запроса — 20 с. */
const PAGE_START_LIMIT_MS = 14_000;
/** Клиентов за один вызов карточек (≈ 0,5 с на клиента с паузой между запросами). */
const CREATED_BATCH = 20;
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

export type GuestQrStatsTurn =
  | { idle: true }
  | {
      idle: false;
      pages: number;
      rows: number;
      passDone: boolean;
      created: number;
      unknown: number;
      error?: string;
    };

async function rpc<T>(db: LooseDb, fn: string, args: Record<string, unknown>) {
  const r = await db.rpc(fn, args);
  if (r.error) throw Error(r.error.message);
  return r.data as T;
}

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
  started: number,
  counts: { pages: number; rows: number; passDone: boolean },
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
    keepGoing: () => Date.now() - started < PAGE_START_LIMIT_MS,
  });
  counts.passDone = done.closed;
  // Перечитывание дошло до конца списка — следующее через неделю. Не записалось — не
  // страшно: следующий проход просто снова прочитает список целиком.
  if (mode === "reread" && done.closedEmpty)
    await rpc(db, "crm_guest_qr_accrual_reread_done", { p_venue: venue.venueId });
}

/** Даты регистрации: карточки клиентов, которых ещё не читали, до конца хода. */
async function readCreated(
  db: LooseDb,
  source: Source,
  venue: PickedVenue,
  deadline: number,
  counts: { created: number; unknown: number },
) {
  while (Date.now() < deadline - 1_000) {
    const ids = parseMissingClients(
      await rpc(db, "crm_guest_qr_created_missing", {
        p_venue: venue.venueId,
        p_limit: CREATED_BATCH,
      }),
    );
    if (!ids.length) return;
    const rows: { qrId: number; createdAt: string | null }[] = [];
    const missing: number[] = [];
    const save = async () => {
      if (missing.length && !rows.length) {
        // Все карточки пачки ответили 500 — это может быть и сбой Quick Resto. Справочник
        // групп читается — значит, Quick Resto жив и этих клиентов правда нет.
        await source.guestGroups();
      }
      const all = [
        ...rows,
        ...missing.map((qrId) => ({ qrId, createdAt: null })),
      ];
      if (!all.length) return 0;
      const saved = await rpc<{ saved?: number; unknown?: number }>(
        db,
        "crm_guest_qr_created_save",
        { p_venue: venue.venueId, p_rows: all },
      );
      counts.created += Number(saved?.saved ?? 0);
      counts.unknown += Number(saved?.unknown ?? 0);
      return all.length;
    };
    try {
      for (const id of ids) {
        if (Date.now() >= deadline - 500) break;
        const card = await source.customer(id);
        if (card === null) {
          missing.push(id);
          continue;
        }
        const createdAt = parseCustomerCreated(card, id);
        // Чужая или пустая карточка — не сохраняем, перечитаем в следующий ход.
        if (createdAt !== undefined) rows.push({ qrId: id, createdAt });
      }
    } catch (error) {
      // Прочитанное до сбоя (429, таймаут) сохраняем, если Quick Resto отвечал.
      if (rows.length) await save().catch(() => {});
      throw error;
    }
    const done = await save();
    // Не дочитали пачку (время, чужая карточка) — дальше в этом ходе не идём: те же
    // клиенты снова встали бы первыми.
    if (done < ids.length) return;
  }
}

export async function processGuestQrStats(
  input: { budgetMs?: number } = {},
): Promise<GuestQrStatsTurn> {
  const started = Date.now();
  const deadline = started + (input.budgetMs ?? TURN_MS);
  const db = asLooseDb(createAdminClient());
  const picked = await db.rpc("crm_guest_qr_next_venue");
  if (picked.error)
    throw Error("Не удалось выбрать заведение для статистики клиентов Quick Resto");
  const venue = picked.data as PickedVenue | null;
  if (!venue) return { idle: true };

  const counts = { pages: 0, rows: 0, passDone: false, created: 0, unknown: 0 };
  let error: string | undefined;
  try {
    const { source } = await financeSource({
      account_id: venue.accountId,
      venue_id: venue.venueId,
      business_date: businessDate(new Date(), venue.timezone, venue.dayStartHour),
      request: { timezone: venue.timezone, dayStartHour: venue.dayStartHour },
      provider: venue.provider,
    });
    await readAccruals(db, source, venue, started, counts);
    await readCreated(db, source, venue, deadline, counts);
  } catch (e) {
    const limited =
      e instanceof SalesRateLimitError || e instanceof QuickRestoRateLimitError;
    if (limited)
      await pauseProvider(
        db,
        venue.accountId,
        e instanceof SalesRateLimitError ? e.retryAfterMs : RATE_LIMIT_DEFAULT_MS,
      );
    error =
      e instanceof Error && e.message
        ? e.message
        : "Не удалось прочитать статистику клиентов Quick Resto";
    console.error(
      `[guest-qr-stats] заведение ${venue.venueId}${limited ? " (пауза)" : ""}:`,
      error,
    );
  }
  if (!error && counts.pages === 0 && counts.created + counts.unknown === 0)
    return { idle: true };
  return { idle: false, ...counts, ...(error ? { error } : {}) };
}
