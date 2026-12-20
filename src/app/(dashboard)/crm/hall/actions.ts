"use server";

import { after } from "next/server";
import { z } from "zod";
import { actionResult, type ActionResult } from "@/lib/actions/result";
import { listAuditEvents } from "@/lib/audit/list";
import { writeAuditEvent } from "@/lib/audit/write";
import {
  reservationHistory,
  type ReservationHistoryCursor,
  type ReservationHistoryPage,
} from "@/lib/hall/history";
import {
  dayGuestIds, mapGuestHit, mapHallDay, withGuestExtras, type GuestExtras, type GuestHit, type HallDay,
} from "@/lib/hall/map";
import {
  companionsSchema, reservationInputSchema, type ReservationAction, type ReservationCommandInput,
} from "@/lib/hall/schema";
import { usualTimeText } from "@/lib/guests/usual-time";
import { MAX_PERIOD_DAYS, normalizePeriod } from "@/lib/hall/period";
import type { HallPeriodData } from "@/lib/hall/period-rows";
import { hookahRightText } from "@/lib/hall/hookah";
import { asLooseDb } from "@/lib/supabase/loose";
import { refreshGuestMetricsQuietly } from "@/lib/guests/metrics";
import { mediaUrl } from "@/lib/storage/media";
import { createClient, getCachedActiveAccountId, getCachedPermissions, getCachedUser } from "@/lib/supabase/server";
import type { Json } from "@/types/database";

async function activeVenue() {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_active_venue_id");
  if (error || typeof data !== "string") throw new Error("Выберите заведение");
  return { supabase, venueId: data };
}

export async function loadHallDay(date: string): Promise<ActionResult<HallDay>> {
  return actionResult(async () => {
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Проверьте дату").parse(date);
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await supabase.rpc("crm_hall_day", { p_venue: venueId, p_date: day });
    if (error) throw new Error(error.message);
    const hall = mapHallDay(data);
    return withGuestExtras(hall, await guestExtras(supabase, venueId, dayGuestIds(hall), hall.businessDate));
  }, "Не удалось загрузить зал");
}

/**
 * Фото гостей и их прошлый визит (раньше дня на экране) — `crm_guest_visit_extras`:
 * крупное фото при наведении на аватар и «Последний визит» в мини-карточке резерва.
 * Не получилось (функции ещё нет в базе, сбой) — день без них, а не ошибка зала.
 */
async function guestExtras(
  supabase: Awaited<ReturnType<typeof createClient>>,
  venueId: string,
  ids: string[],
  /** Последний визит раньше этой даты; null — раньше сегодняшнего рабочего дня. */
  before: string | null,
): Promise<GuestExtras> {
  const out = new Map<string, { photoUrl: string | null; lastVisit: string | null; usualTime: string | null; friendIds: string[] }>();
  if (ids.length === 0) return out;
  const [res, account] = await Promise.all([
    supabase.rpc("crm_guest_visit_extras", { p_venue: venueId, p_guests: ids, p_before: before }),
    getCachedActiveAccountId(),
  ]);
  if (res.error) return out;
  const parsed = extrasSchema.safeParse(res.data);
  if (!parsed.success) return out;
  for (const g of parsed.data.guests) {
    // Фото — только из папки своего аккаунта (как в базе гостей), постоянным адресом.
    const photoUrl = g.photoPath && account && g.photoPath.startsWith(`${account}/`) ? mediaUrl("crm-guest-photos", g.photoPath) : null;
    out.set(g.id, {
      photoUrl,
      lastVisit: g.lastVisit,
      usualTime: usualTimeText(g.arrivals ?? [], parsed.data.dayStart ?? 0),
      friendIds: g.friends ?? [],
    });
  }
  return out;
}

const extrasSchema = z.object({
  today: z.string(),
  dayStart: z.number().optional(),
  guests: z.array(
    z.object({
      id: z.string(),
      photoPath: z.string().nullable(),
      lastVisit: z.string().nullable(),
      arrivals: z.array(z.tuple([z.number(), z.number()])).optional(),
      friends: z.array(z.string()).optional(),
    }),
  ),
});

/** Сколько событий истории резерва отдаёт одна порция (и добавляет «Показать ещё»). */
const HISTORY_PAGE = 20;

/**
 * История резерва для боковой панели: кто создал, перенёс, пересадил, продлил, закрыл,
 * отменил — из журнала (`crm.reservation.*`, пишет команда резервов). Порциями по
 * `HISTORY_PAGE`, от новых к старым; `before` — курсор предыдущей порции. Читать можно с
 * правом на резервы, без общего журнала (политика `audit_logs_select`, миграция 440).
 */
export async function loadReservationHistory(
  id: string,
  before?: ReservationHistoryCursor | null,
): Promise<ActionResult<ReservationHistoryPage>> {
  return actionResult(async () => {
    const rid = z.string().uuid("Резерв не найден").parse(id);
    const cursor = before
      ? z.object({ at: z.string().datetime({ offset: true }), id: z.string().uuid() }).parse(before)
      : null;
    const { events, hasMore, error } = await listAuditEvents({
      entityType: "reservation",
      entityId: rid,
      pageSize: HISTORY_PAGE,
      beforeCreatedAt: cursor?.at,
      beforeId: cursor?.id,
    });
    if (error) throw new Error(error);
    const last = events.at(-1);
    return {
      items: reservationHistory(events.map((e) => ({
        id: e.id, action_code: e.action_code, details: e.details, created_at: e.created_at,
        actor: e.actor ? { name: e.actor.name, gender: e.actor.gender } : null,
      }))),
      more: hasMore && last ? { at: last.created_at, id: last.id } : null,
    };
  }, "Не удалось загрузить историю резерва");
}

/** Сколько броней в каждый день месяца (`month` — любой день месяца) — точки в календаре новой брони. */
export async function loadHallMonth(month: string): Promise<ActionResult<{ date: string; count: number }[]>> {
  return actionResult(async () => {
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Проверьте месяц").parse(month);
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await supabase.rpc("crm_hall_month_load", { p_venue: venueId, p_month: day });
    if (error) throw new Error(error.message);
    return z.array(z.object({ date: z.string(), count: z.number() })).parse(data ?? []);
  }, "Не удалось загрузить календарь резервов");
}

/**
 * «Список» за период (`crm_hall_period`, до 62 дней): резервы каждой даты с резервами в том
 * же виде, что у дня на экране (`mapHallDay`), и столы периода (в том числе архивные).
 * Фото гостей — одним запросом на весь период.
 */
export async function loadHallPeriod(from: string, to: string): Promise<ActionResult<HallPeriodData>> {
  return actionResult(async () => {
    const period = normalizePeriod(
      z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Проверьте период").parse(from),
      z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Проверьте период").parse(to),
    );
    if (!period) throw new Error(`Период — не больше ${MAX_PERIOD_DAYS} дней`);
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await asLooseDb(supabase).rpc("crm_hall_period", { p_venue: venueId, p_from: period.from, p_to: period.to });
    if (error) throw new Error(error.message);
    const raw = (data && typeof data === "object" ? data : {}) as { days?: unknown; tables?: unknown };
    const rawDays = Array.isArray(raw.days) ? raw.days : [];
    // Столы приходят один раз на период: вкладываем их в день, которым `mapHallDay` их разберёт.
    const tables = rawDays.length === 0
      ? []
      : mapHallDay({ ...(rawDays[0] as object), tables: raw.tables, reservations: [], carryOver: [] }).tables;
    const days = rawDays.map((d) => mapHallDay(d));
    const ids = [...new Set(days.flatMap((d) => dayGuestIds(d)))];
    const extras = await guestExtras(supabase, venueId, ids, null);
    return {
      from: period.from,
      to: period.to,
      tables,
      days: days.map((d) => ({ date: d.businessDate, reservations: withGuestExtras(d, extras).reservations })),
    };
  }, "Не удалось загрузить резервы за период");
}

export async function searchGuests(query: string): Promise<ActionResult<GuestHit[]>> {
  return actionResult(async () => {
    const q = z.string().max(100, "Запрос слишком длинный").parse(query).trim();
    if (q.length < 2) return [];
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await supabase.rpc("crm_guest_search", { p_venue: venueId, p_query: q });
    if (error) throw new Error(error.message);
    const details = (await getCachedPermissions()).includes("crm.view_guest_details");
    const hits = (Array.isArray(data) ? data : [])
      .map((row) => mapGuestHit(row, details))
      .filter((hit): hit is GuestHit => hit !== null);
    // Фото, привычки и знакомые найденного гостя: «Знакомые в зале» при посадке и в шаге «Стол».
    const extras = await guestExtras(supabase, venueId, hits.map((h) => h.id), null);
    return hits.map((h) => {
      const e = extras.get(h.id);
      return e ? { ...h, ...e } : h;
    });
  }, "Не удалось найти гостей");
}

/**
 * «Не используется сегодня»: стол закрыт на текущую рабочую дату заведения (или снова
 * открыт). Право — «менять брони»; сидящих гостей и брони на сегодня проверяет база.
 */
export async function setTableClosedToday(tableId: string, closed: boolean, reason = ""): Promise<ActionResult> {
  return actionResult(async () => {
    const id = z.string().uuid("Стол не найден").parse(tableId);
    const { supabase, venueId } = await activeVenue();
    const why = z.string().trim().max(200, "Причина — не длиннее 200 символов").parse(reason);
    if (closed && !why) throw new Error("Укажите причину, почему стол не используется");
    const { data, error } = await supabase.rpc("crm_table_set_closed_today", {
      p_venue: venueId, p_table: id, p_closed: closed, p_reason: closed ? why : "",
    });
    if (error) throw new Error(error.message);
    const { changed, ...out } = z.object({
      code: z.string(), name: z.string(), closedOn: z.string().nullable(), reason: z.string().nullable(), changed: z.boolean(),
    }).parse(data);
    // Ничего не поменялось (повторное нажатие) — в журнал не пишем.
    if (!changed) return;
    const [user, accountId] = await Promise.all([getCachedUser(), getCachedActiveAccountId()]);
    if (user && accountId) {
      await writeAuditEvent({
        accountId, venueId, userId: user.id, actionCode: "crm.venue_table.updated",
        entityType: "venue_table", entityId: id, details: out,
      });
    }
  }, closed ? "Не удалось закрыть стол на сегодня" : "Не удалось вернуть стол");
}

/**
 * Действия, после которых у гостя может появиться или пропасть визит (резерв seated/finished):
 * посадка без резерва, посадка, закрытие стола, отмена своего последнего действия; правка —
 * если у сидящего или ушедшего резерва сменили гостя.
 */
const VISIT_ACTIONS: ReadonlySet<ReservationAction> = new Set(["walk_in", "seat", "finish", "revert", "update"]);

/** Гость и состояние резерва (для пересчёта статуса гостя); не прочиталось — null. */
async function reservationGuest(
  supabase: Awaited<ReturnType<typeof createClient>>,
  venueId: string,
  id: string,
): Promise<{ guestId: string | null; state: string } | null> {
  const { data } = await supabase.from("reservations").select("guest_id,state").eq("venue_id", venueId).eq("id", id).maybeSingle();
  return data ? { guestId: data.guest_id, state: data.state } : null;
}

const commandSchema = z.object({
  id: z.string().uuid().optional(),
  revision: z.number().int().min(1).optional(),
  request: z.string().uuid("Повторите действие"),
  input: z.unknown(),
});

/**
 * `request` задаёт клиент: повтор с тем же значением не создаёт вторую бронь.
 * `repeated` — создание с этим ключом уже прошло (форма восстановлена после
 * обновления приложения и поправлена): база вернула созданный резерв (479),
 * а с ним — записанные число гостей и гостя (`partySize`, `guestId`).
 */
export async function reservationCommand(
  action: ReservationAction,
  command: ReservationCommandInput,
): Promise<ActionResult<{ id: string; revision: number; carsDropped?: number; carsCapped?: boolean; lateMin?: number; repeated?: boolean; partySize?: number; guestId?: string | null }>> {
  return actionResult(async () => {
    if (!Object.hasOwn(reservationInputSchema, action)) throw new Error("Неизвестное действие");
    const schema = reservationInputSchema[action];
    const cmd = commandSchema.parse(command);
    const input = schema.parse(cmd.input ?? {});
    const { supabase, venueId } = await activeVenue();
    // Смена гостя у резерва: прежний гость тоже теряет визит — запомнить его до правки.
    const guestChange = action === "update" && !!cmd.id && (input as { guest?: unknown })?.guest !== undefined;
    const before = guestChange && cmd.id ? await reservationGuest(supabase, venueId, cmd.id) : null;
    const { data, error } = await supabase.rpc("crm_reservation_command", {
      p_venue: venueId,
      p_action: action,
      p_id: (cmd.id ?? null) as string, // null, не undefined: PostgREST ищет функцию по всем аргументам
      p_revision: (cmd.revision ?? null) as number,
      p_request: cmd.request,
      p_input: input as Json,
    });
    if (error) throw new Error(error.message);
    const out = z.object({
      id: z.string(), revision: z.number(), carsDropped: z.number().int().optional(), carsCapped: z.boolean().optional(),
      lateMin: z.number().int().optional(), repeated: z.boolean().optional(),
      partySize: z.number().int().optional(), guestId: z.string().nullable().optional(),
    }).parse(data);
    // Статус гостя (визит — резерв seated/finished) — сразу, а не со следующим полным
    // пересчётом. Только после успешного действия и уже после ответа (after): хостес не
    // ждёт пересчёта, который может стоять в очереди за полным пересчётом заведения;
    // сбой пересчёта только в лог.
    if (VISIT_ACTIONS.has(action) && (action !== "update" || guestChange)) {
      const now = await reservationGuest(supabase, venueId, out.id);
      const visit = (r: { state: string } | null) => r?.state === "seated" || r?.state === "finished";
      if (action !== "update" || visit(before) || visit(now))
        after(() => refreshGuestMetricsQuietly(venueId, [before?.guestId, now?.guestId]));
    }
    // carsDropped — сколько новых номеров машин не вошло в карточку гостя (там до 20;
    // число — только с правом на подробности, без него — carsCapped);
    // lateMin — опоздание, записанное при посадке.
    return {
      id: out.id, revision: out.revision,
      ...(out.carsDropped ? { carsDropped: out.carsDropped } : {}),
      ...(out.carsCapped ? { carsCapped: true } : {}),
      ...(out.lateMin !== undefined ? { lateMin: out.lateMin } : {}),
      // Повтор создания: что на самом деле записано (окно могли поправить после перезагрузки).
      ...(out.repeated ? { repeated: true, partySize: out.partySize, guestId: out.guestId ?? null } : {}),
    };
  }, "Не удалось сохранить резерв");
}

/**
 * «Пропуск заказан» у резерва с машинами (отметку можно снять). Ревизию резерва не
 * меняет; повтор того же состояния база не записывает. Журнал пишет база.
 */
export async function reservationPass(id: string, ordered: boolean): Promise<ActionResult<{ id: string; ordered: boolean }>> {
  return actionResult(async () => {
    const rid = z.string().uuid("Резерв недоступен. Обновите экран").parse(id);
    const on = z.boolean().parse(ordered);
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await supabase.rpc("crm_reservation_pass", { p_venue: venueId, p_id: rid, p_ordered: on });
    if (error) throw new Error(error.message);
    return z.object({ id: z.string(), ordered: z.boolean() }).parse(data);
  }, "Не удалось сохранить отметку пропуска");
}

/**
 * Галочка «Кальян к приходу» на карточке стола или в мини-карточке — как отметка пропуска:
 * `handed` true — передан мастеру (то же, что «Передал(а)» на рабочей станции: напоминание
 * уходит со всех станций), false — снять (в окне напоминания плашка станции вернётся).
 * `crm_hall_hookah_handed` (485); пульс раздела резервов обновляет все экраны. Перенос резерва
 * на другое время — снова не передан. Журнал не пишется: резерв не меняется.
 */
export async function reservationHookah(id: string, handed: boolean): Promise<ActionResult<{ id: string; handed: boolean }>> {
  return actionResult(async () => {
    const rid = z.string().uuid("Резерв недоступен. Обновите экран").parse(id);
    const on = z.boolean().parse(handed);
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await asLooseDb(supabase).rpc("crm_hall_hookah_handed", {
      p_venue: venueId, p_reservation: rid, p_handed: on,
    });
    if (error) throw new Error(hookahRightText(error.message));
    return z.object({ id: z.string(), handed: z.boolean() }).parse(data);
  }, "Не удалось сохранить отметку кальяна");
}

/**
 * «Гости приходили» / «Гости не приходили» у резерва, заполненного по кассе (право менять
 * резервы, 7 рабочих дней). Проверки и журнал — в базе (`crm_reservation_correct`).
 */
export async function correctReservation(
  id: string,
  revision: number,
  came: boolean,
  input: { tableIds?: string[]; arrivedAt?: string; finishedAt?: string },
): Promise<ActionResult<{ id: string; revision: number }>> {
  return actionResult(async () => {
    const rid = z.string().uuid("Резерв недоступен. Обновите экран").parse(id);
    const rev = z.number().int().parse(revision);
    const did = z.boolean().parse(came);
    const data = z.object({
      tableIds: z.array(z.string().uuid()).min(1).max(20),
      arrivedAt: z.string().datetime({ offset: true }),
      finishedAt: z.string().datetime({ offset: true }),
    });
    const body = did ? data.parse(input) : {};
    const { supabase, venueId } = await activeVenue();
    const res = await asLooseDb(supabase).rpc("crm_reservation_correct", {
      p_venue: venueId, p_id: rid, p_revision: rev, p_came: did, p_input: body,
    });
    if (res.error) throw new Error(res.error.message);
    return z.object({ id: z.string(), revision: z.number().int() }).parse(res.data);
  }, "Не удалось исправить резерв");
}

/** Что удалится вместе с резервом: заметки к нему и гость, которого создал сам резерв (миграция 484). */
export async function reservationDeletePreview(id: string): Promise<ActionResult<{ notes: number; guestDeletable: boolean }>> {
  return actionResult(async () => {
    const rid = z.string().uuid("Резерв недоступен. Обновите экран").parse(id);
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await asLooseDb(supabase).rpc("crm_reservation_delete_preview", { p_venue: venueId, p_id: rid });
    if (error) throw new Error(error.message);
    return z.object({ notes: z.number().int(), guestDeletable: z.boolean() }).parse(data);
  }, "Не удалось проверить резерв");
}

/**
 * «Удалить резерв» (право `crm.delete_reservations`): причина обязательна, резерв удаляется
 * совсем — его нет в истории и статистике гостя, заметки к нему удалены;
 * `withGuest` — и гость, которого создал этот резерв, если у гостя ничего другого нет (база
 * проверяет заново). Журнал (одна строка `crm.reservation.deleted` с причиной) пишет база
 * (миграции 484 и 497).
 */
export async function deleteReservation(
  id: string,
  revision: number,
  withGuest: boolean,
  reason: string,
): Promise<ActionResult<{ id: string; notes: number; guestDeleted: boolean }>> {
  return actionResult(async () => {
    const rid = z.string().uuid("Резерв недоступен. Обновите экран").parse(id);
    const rev = z.number().int().parse(revision);
    const guest = z.boolean().parse(withGuest);
    const why = z.string({ required_error: "Удаление обновилось — обновите страницу", invalid_type_error: "Удаление обновилось — обновите страницу" }).trim().min(1, "Укажите причину удаления").max(500, "Причина слишком длинная").parse(reason);
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await asLooseDb(supabase).rpc("crm_reservation_delete", {
      p_venue: venueId, p_id: rid, p_revision: rev, p_with_guest: guest, p_reason: why,
    });
    if (error) throw new Error(error.message);
    return z.object({ id: z.string(), notes: z.number().int(), guestDeleted: z.boolean() }).parse(data);
  }, "Не удалось удалить резерв");
}

const cashSeatSchema = z.object({
  tableId: z.string().uuid("Стол не найден"),
  openedAt: z.array(z.string().max(40)).min(1).max(20),
  partySize: z.number().int().min(1, "Укажите число гостей").max(60, "Для одного стола — не больше 60 гостей"),
  durationMin: z.number().int().min(30).max(900),
  guest: z.object({ id: z.string().uuid() }).nullable(),
});

/** «Это другие гости»: часть чеков стола — отдельной посадкой (`crm_hall_cash_seat`). */
export async function cashSeat(
  request: string,
  input: z.infer<typeof cashSeatSchema>,
): Promise<ActionResult<{ id: string; revision: number; repeated?: boolean }>> {
  return actionResult(async () => {
    const { guest, ...rest } = cashSeatSchema.parse(input);
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await asLooseDb(supabase).rpc("crm_hall_cash_seat", {
      p_venue: venueId, p_request: z.string().uuid().parse(request), p_input: guest ? { ...rest, guest } : rest,
    });
    if (error) throw new Error(error.message);
    const out = z.object({ id: z.string(), revision: z.number(), repeated: z.boolean().optional() }).parse(data);
    if (guest) after(() => refreshGuestMetricsQuietly(venueId, [guest.id]));
    return out;
  }, "Не удалось сохранить посадку");
}

/**
 * «Это другие гости» у прихода, отмеченного кассой: резерв возвращается в «Ждём», чеки и время
 * уходят в отдельную посадку без резерва (`crm_hall_cash_split`, миграция 512).
 */
export async function cashSplit(id: string, revision: number): Promise<ActionResult<{ id: string; revision: number; walkInId: string }>> {
  return actionResult(async () => {
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await asLooseDb(supabase).rpc("crm_hall_cash_split", {
      p_venue: venueId, p_id: z.string().uuid().parse(id), p_revision: z.number().int().parse(revision),
    });
    if (error) throw new Error(error.message);
    return z.object({ id: z.string(), revision: z.number(), walkInId: z.string() }).parse(data);
  }, "Не удалось вернуть резерв в «Ждём»");
}

/**
 * «Поменять столами»: два резерва одного дня меняются текущими столами одной командой
 * (`crm_reservation_swap`, миграция 524). `request` — ключ запроса: повтор после обрыва
 * сети база узнаёт и отвечает прежним результатом.
 */
export async function swapReservations(
  a: { id: string; revision: number }, b: { id: string; revision: number }, request: string,
): Promise<ActionResult<{ a: { id: string; revision: number }; b: { id: string; revision: number } }>> {
  return actionResult(async () => {
    const ref = z.object({ id: z.string().uuid(), revision: z.number().int().min(1) });
    const x = ref.parse(a), y = ref.parse(b);
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await asLooseDb(supabase).rpc("crm_reservation_swap", {
      p_venue: venueId, p_a: x.id, p_a_revision: x.revision, p_b: y.id, p_b_revision: y.revision,
      p_request: z.string().uuid("Повторите действие").parse(request),
    });
    if (error) throw new Error(error.message);
    return z.object({ a: ref, b: ref }).parse(data);
  }, "Не удалось поменять столы");
}

/**
 * Исправление статуса в карточке резерва — шаг назад (`crm_reservation_reopen`, миграция 524):
 * сидят → ждём, ушли → сидят, отменён / не пришли → ждём. `state` — куда возвращаем: база сверяет
 * его с текущим статусом и откажет, если резерв тем временем изменили.
 */
export async function reopenReservation(
  id: string, revision: number, state: "booked" | "seated", request: string,
): Promise<ActionResult<{ id: string; revision: number }>> {
  return actionResult(async () => {
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await asLooseDb(supabase).rpc("crm_reservation_reopen", {
      p_venue: venueId, p_id: z.string().uuid().parse(id), p_revision: z.number().int().parse(revision),
      p_state: z.enum(["booked", "seated"]).parse(state), p_request: z.string().uuid("Повторите действие").parse(request),
    });
    if (error) throw new Error(error.message);
    const out = z.object({ id: z.string(), revision: z.number() }).parse(data);
    // Визит, неявка и отмена гостя поменялись — статус гостя сразу, как после `revert`
    // (VISIT_ACTIONS у reservationCommand), а не со следующим полным пересчётом.
    const now = await reservationGuest(supabase, venueId, out.id);
    if (now?.guestId) after(() => refreshGuestMetricsQuietly(venueId, [now.guestId]));
    return out;
  }, "Не удалось исправить статус резерва");
}

/**
 * «Вернуть за стол»: стол закрыли, а чек на кассе открыт — те же гости снова сидят
 * (`crm_hall_cash_return`, миграция 513).
 */
export async function cashReturn(id: string, revision: number): Promise<ActionResult<{ id: string; revision: number }>> {
  return actionResult(async () => {
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await asLooseDb(supabase).rpc("crm_hall_cash_return", {
      p_venue: venueId, p_id: z.string().uuid().parse(id), p_revision: z.number().int().parse(revision),
    });
    if (error) throw new Error(error.message);
    return z.object({ id: z.string(), revision: z.number() }).parse(data);
  }, "Не удалось вернуть гостей за стол");
}

/**
 * Новый гость из «Изменить» у сидящих — до сохранения списка (`crm_hall_new_guest`,
 * миграция 514). `request` — один на введённое: повтор не заводит гостя дважды. Гость с тем
 * же телефоном не заводится, возвращается он.
 */
export async function seatGuest(request: string, guest: unknown): Promise<ActionResult<{ id: string }>> {
  return actionResult(async () => {
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await asLooseDb(supabase).rpc("crm_hall_new_guest", {
      p_venue: venueId, p_request: z.string().uuid("Повторите действие").parse(request), p_guest: guest,
    });
    if (error) throw new Error(error.message);
    return { id: z.string().uuid().parse(data) };
  }, "Не удалось завести гостя");
}

/** Кто сидит вместе с главным гостем — список целиком (`crm_reservation_companions_set`, миграция 514). */
export async function reservationCompanions(
  id: string, revision: number, request: string, guests: unknown,
): Promise<ActionResult<{ id: string; revision: number }>> {
  return actionResult(async () => {
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await asLooseDb(supabase).rpc("crm_reservation_companions_set", {
      p_venue: venueId, p_id: z.string().uuid().parse(id), p_revision: z.number().int().parse(revision),
      p_request: z.string().uuid("Повторите действие").parse(request), p_guests: companionsSchema.parse(guests),
    });
    if (error) throw new Error(error.message);
    const out = z.object({ id: z.string(), revision: z.number(), changed: z.array(z.string()) }).parse(data);
    // Визит появился или пропал — статус этих гостей пересчитывается уже после ответа.
    if (out.changed.length) after(() => refreshGuestMetricsQuietly(venueId, out.changed));
    return { id: out.id, revision: out.revision };
  }, "Не удалось сохранить список гостей");
}

/** Кого касса записала в уже рассчитанную посадку (`crm_hall_cash_added`, миграция 515). */
export async function cashAddedGuests(id: string): Promise<ActionResult<{ id: string; name: string }[]>> {
  return actionResult(async () => {
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await asLooseDb(supabase).rpc("crm_hall_cash_added", { p_venue: venueId, p_id: z.string().uuid().parse(id) });
    if (error) throw new Error(error.message);
    return z.array(z.object({ id: z.string(), name: z.string() })).parse(data);
  }, "Не удалось прочитать гостей с кассы");
}

/** Крестик у записанного кассой после расчёта (`crm_hall_cash_remove`, миграция 515). */
export async function cashRemoveGuest(id: string, guest: string): Promise<ActionResult<{ changed: string[] }>> {
  return actionResult(async () => {
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await asLooseDb(supabase).rpc("crm_hall_cash_remove", {
      p_venue: venueId, p_id: z.string().uuid().parse(id), p_guest: z.string().uuid().parse(guest),
    });
    if (error) throw new Error(error.message);
    const out = z.object({ changed: z.array(z.string()) }).parse(data);
    if (out.changed.length) after(() => refreshGuestMetricsQuietly(venueId, out.changed));
    return out;
  }, "Не удалось убрать гостя");
}

/** «Это они» и «Объединить»: резерв забирает посадку без резерва за своим столом (`crm_hall_cash_merge`). */
export async function cashMerge(
  keepId: string, cashId: string, auto = false,
): Promise<ActionResult<{ merged: boolean; separate?: boolean; id?: string; revision: number | null }>> {
  return actionResult(async () => {
    const { supabase, venueId } = await activeVenue();
    const { data, error } = await asLooseDb(supabase).rpc("crm_hall_cash_merge", {
      p_venue: venueId, p_keep: z.string().uuid().parse(keepId), p_cash: z.string().uuid().parse(cashId),
      p_auto: z.boolean().parse(auto),
    });
    if (error) throw new Error(error.message);
    const out = z.object({ merged: z.boolean(), separate: z.boolean().optional(), id: z.string().optional(), revision: z.number().optional() }).parse(data);
    return { merged: out.merged, separate: out.separate, id: out.id, revision: out.revision ?? null };
  }, "Не удалось объединить записи");
}
