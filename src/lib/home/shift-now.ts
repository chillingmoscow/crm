import "server-only";

import { attendanceSourceAtDate } from "@/lib/payroll/attendance";
import type { AttendanceRule, RoleMarkRule } from "@/lib/payroll/types";
import { dayWindow } from "@/lib/sales/time";
import { loadFirstShiftIds } from "@/lib/schedule/first-shift-server";
import { effectiveMetrics, type DayStatus, type SalesDay } from "@/lib/sales/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { asLooseDb } from "@/lib/supabase/loose";
import { createClient } from "@/lib/supabase/server";

import { getHomeContext } from "./context";
import { markCountsForShift, type ArrivalMark } from "./shift-arrival";

export type ShiftPerson = {
  shiftId: string;
  userId: string | null;
  /** Сотрудник ведомости без аккаунта — чтобы две его смены не дали двух людей. */
  casualId: string | null;
  name: string;
  avatarUrl: string | null;
  role: string | null;
  startsAt: string;
  endsAt: string;
  /**
   * Отметка прихода (табель или «Отметить приход» на станции): `true` — отметился, `false` — смена началась, а
   * отметки нет, `null` — не знаем (смена ещё не началась, нет права на
   * отметки или данные за день ещё не пришли).
   */
  checkedIn: boolean | null;
  /** Первая смена человека в заведении (`loadFirstShiftIds`). */
  first: boolean;
};

export type ShiftNow = {
  businessDay: string;
  timezone: string;
  /** Кто на смене сегодня; `null` — блок команды не показываем (нет права). */
  team: ShiftPerson[] | null;
  /**
   * Именинники сегодняшней смены (рабочая дата заведения) — строка «Сегодня на смене
   * день рождения у …» и торт в стопке. Только имя: сама дата рождения сюда не приходит
   * (`home_shift_birthdays`, 488). `null` — нет права на планирование графика.
   */
  birthdays: { userId: string; name: string; gender: "male" | "female" | null }[] | null;
  /** Отметки за день: `null` — нет права; `syncedAt: null` — данных ещё нет. */
  attendance: { syncedAt: string | null } | null;
  /** Оборот смены; `null` — нет права на смены продаж. */
  turnover: { value: number | null; status: DayStatus | null; syncedAt: string | null } | null;
  /** Когда собраны эти данные (ISO). */
  loadedAt: string;
};

type TeamRow = {
  id: string;
  user_id: string | null;
  /** Сотрудник ведомости (Quick Resto) без аккаунта в приложении. */
  casual_id: string | null;
  casual_name: string | null;
  casual_role_name: string | null;
  title: string | null;
  starts_at: string;
  ends_at: string;
};
type AttendanceRow = {
  shift_id: string | null;
  employee_id: string | null;
  status: string;
  business_date: string;
  starts_at: string;
  ends_at: string | null;
};
type StationMarkRow = { shift_id: string | null; employee_id: string; business_date: string; marked_at: string };
/** Строка `home_shift_birthdays` (488). */
type BirthdayRow = { userId: string; firstName: string | null; gender: string | null };
/** Строки табеля, которые означают приход (как в 471 `station_home_shift`). */
const ARRIVAL_STATUSES = new Set(["confirmed", "deviation", "open", "unplanned"]);
type StaffRow = {
  user_id: string;
  first_name: string | null;
  last_name: string | null;
  avatar_url: string | null;
  role_name: string | null;
};

/** Видит ли человек блок «Смена сейчас»: команду (планирование) или оборот. */
export function canSeeShiftNow(permissions: Set<string>): boolean {
  return permissions.has("schedule.view_all") || permissions.has("sales.view_shifts");
}

/**
 * «Смена сейчас» на главной: кто сегодня на смене по опубликованному графику,
 * кто из начавших смену не отметился (табель или отметка станции) и оборот
 * открытой смены.
 * Каждая часть — по своему праву; запросы идут параллельно. Отказ одной
 * части бросает исключение — блок покажет «не удалось загрузить», а
 * автообновление — «не удалось обновить», не выдавая старое за новое.
 */
export async function loadShiftNow(): Promise<ShiftNow | null> {
  const ctx = await getHomeContext();
  if (!ctx) return null;
  const can = (code: string) => ctx.permissions.has(code);
  const supabase = await createClient();
  const db = asLooseDb(supabase);
  const window = dayWindow(ctx.businessDay, ctx.timezone, ctx.dayStartHour);
  const from = new Date(window.start).toISOString();
  const to = new Date(window.end).toISOString();
  const seeTeam = can("schedule.view_all");
  const seeMarks = seeTeam && can("payroll.view");

  const [team, staff, marks, stationMarks, source, sales, birthdays, ruleRows, employeeRows, settingsRow, roleMarkRows] = await Promise.all([
    seeTeam
      ? (db.rpc("schedule_team_shifts", { p_from: from, p_to: to }) as Promise<{
          data: TeamRow[] | null;
          error: { message: string } | null;
        }>)
      : null,
    seeTeam
      ? (db.rpc("get_venue_staff", { p_venue_id: ctx.venueId }) as Promise<{
          data: StaffRow[] | null;
          error: { message: string } | null;
        }>)
      : null,
    seeMarks
      ? db
          .from<AttendanceRow[]>("payroll_attendance")
          .select("shift_id,employee_id,status,business_date,starts_at,ends_at")
          .eq("venue_id", ctx.venueId)
          .eq("business_date", ctx.businessDay)
          .limit(1000)
      : null,
    // Отметки станции («Отметить приход») — сразу, не дожидаясь загрузки дня в
    // табель. Таблица закрыта от пользователей; право на отметки проверено выше.
    seeMarks
      ? asLooseDb(createAdminClient())
          .from<StationMarkRow[]>("payroll_station_marks")
          .select("shift_id,employee_id,business_date,marked_at")
          .eq("account_id", ctx.accountId)
          .eq("venue_id", ctx.venueId)
          .eq("business_date", ctx.businessDay)
          .limit(1000)
      : null,
    // Состояние источника за день читается только сервером (как в
    // «Расписании»); право на отметки проверено выше.
    seeMarks
      ? asLooseDb(createAdminClient())
          .from<{ synced_at: string | null }>("payroll_source_days")
          .select("synced_at")
          .eq("account_id", ctx.accountId)
          .eq("venue_id", ctx.venueId)
          .eq("business_date", ctx.businessDay)
          .maybeSingle()
      : null,
    can("sales.view_shifts")
      ? db
          .from<Pick<SalesDay, "status" | "calculated" | "overrides" | "synced_at">>("sales_days")
          .select("status,calculated,overrides,synced_at")
          .eq("venue_id", ctx.venueId)
          .eq("business_date", ctx.businessDay)
          .maybeSingle()
      : null,
    // Дни рождения — признак из базы по рабочей дате заведения, без самих дат
    // (у `profiles.birth_date` нет чтения пользователем). День, окно смен и право
    // база считает и проверяет сама.
    seeTeam
      ? (db.rpc("home_shift_birthdays", { p_venue: ctx.venueId }) as Promise<{
          data: BirthdayRow[] | null;
          error: { message: string } | null;
        }>)
      : null,
    // Кто не отмечается вообще — «по графику» (своё правило или должность, которая не отмечает
    // приход), «не учитывать» — в «Нет отметки прихода» не попадает. Читает сервер, как и отметки выше.
    seeMarks
      ? fetchAllRows(() =>
          asLooseDb(createAdminClient())
            .from<AttendanceRule[]>("payroll_attendance_rules")
            .select("id,employee_id,source,valid_from,reason,created_by,created_at")
            .eq("venue_id", ctx.venueId)
        )
      : null,
    seeMarks
      ? fetchAllRows(() =>
          asLooseDb(createAdminClient())
            .from<{ id: string; local_user_id: string | null }[]>("payroll_employees")
            .select("id,local_user_id")
            .eq("venue_id", ctx.venueId)
            .not("local_user_id", "is", null)
        )
      : null,
    seeMarks
      ? asLooseDb(createAdminClient())
          .from<{ station_marks_from: string | null; role_marks_from: string | null }>("payroll_settings")
          .select("station_marks_from,role_marks_from")
          .eq("venue_id", ctx.venueId)
          .maybeSingle()
      : null,
    seeMarks
      ? (asLooseDb(createAdminClient()).rpc("payroll_role_mark_rules", { p_venue: ctx.venueId }) as unknown as Promise<{
          data: RoleMarkRule[] | null;
          error: { message: string } | null;
        }>)
      : null,
  ]);
  for (const r of [team, staff, marks, stationMarks, source, sales, birthdays, settingsRow, roleMarkRows]) {
    if (r?.error) throw new Error(r.error.message);
  }
  const untracked = new Set<string>();
  for (const e of employeeRows ?? []) {
    if (!e.local_user_id) continue;
    const src = attendanceSourceAtDate(
      ruleRows ?? [], e.id, ctx.businessDay, settingsRow?.data?.station_marks_from,
      { rules: roleMarkRows?.data ?? [], from: settingsRow?.data?.role_marks_from });
    if (src === "schedule" || src === "excluded") untracked.add(e.local_user_id);
  }

  let people: ShiftPerson[] | null = null;
  if (team) {
    const firstShifts = new Set(await loadFirstShiftIds({
      accountId: ctx.accountId,
      venueId: ctx.venueId,
      userIds: (team.data ?? []).flatMap((s) => (s.user_id ? [s.user_id] : [])),
      today: ctx.businessDay,
      timezone: ctx.timezone,
    }));
    const byUser = new Map((staff?.data ?? []).map((s) => [s.user_id, s]));
    // Приход — строка табеля или отметка станции, по одному правилу с
    // зарплатой (`markCountsForShift`): своя смена или отметка без смены того
    // же сотрудника, пришедшая до конца смены (самой ранней его смене дня, которая
    // кончается после отметки). В переходную неделю — и Quick Resto, и станция.
    const arrivals: ArrivalMark[] = [
      ...(marks?.data ?? [])
        .filter((m) => ARRIVAL_STATUSES.has(m.status))
        .map((m) => ({
          shiftId: m.shift_id,
          employeeId: m.employee_id,
          businessDate: m.business_date,
          at: m.starts_at,
          endsAt: m.ends_at,
        })),
      ...(stationMarks?.data ?? []).map((m) => ({
        shiftId: m.shift_id,
        employeeId: m.employee_id,
        businessDate: m.business_date,
        at: m.marked_at,
        endsAt: null,
      })),
    ];
    // Карточку зарплаты в приложении ищем по связке с пользователем.
    const userOf = await employeeUsers(db, ctx.venueId, [
      ...new Set(arrivals.flatMap((m) => (m.employeeId && !m.shiftId ? [m.employeeId] : []))),
    ]);
    const now = Date.now();
    const synced = !!source?.data?.synced_at;
    const dayShifts = (team.data ?? []).filter((s) => {
      const start = Date.parse(s.starts_at);
      return start >= window.start && start < window.end;
    }).map((s) => ({
      id: s.id, startsAt: s.starts_at, endsAt: s.ends_at, userId: s.user_id, casualId: s.casual_id,
    }));
    people = (team.data ?? [])
      // Смена этого рабочего дня — та, что в нём начинается. Смена без
      // сотрудника — не человек на смене: её видно в «Требует внимания».
      .filter((s) => {
        if (!s.user_id && !s.casual_id) return false;
        const start = Date.parse(s.starts_at);
        return start >= window.start && start < window.end;
      })
      .map((s) => {
        const person = s.user_id ? byUser.get(s.user_id) : undefined;
        const name = person
          ? [person.first_name, person.last_name].filter(Boolean).join(" ") || "Сотрудник"
          : (s.casual_name ?? "Сотрудник");
        const started = Date.parse(s.starts_at) <= now;
        const shift = { id: s.id, startsAt: s.starts_at, endsAt: s.ends_at, userId: s.user_id, casualId: s.casual_id };
        const checked = arrivals.some((m) =>
          markCountsForShift(m, shift, ctx.businessDay, (id) => userOf.get(id), dayShifts));
        return {
          shiftId: s.id,
          userId: s.user_id,
          casualId: s.casual_id,
          name,
          avatarUrl: person?.avatar_url ?? null,
          role: person?.role_name ?? s.casual_role_name ?? null,
          startsAt: s.starts_at,
          endsAt: s.ends_at,
          checkedIn:
            !seeMarks || !started || (s.user_id && untracked.has(s.user_id)) ? null : checked ? true : synced ? false : null,
          first: firstShifts.has(s.id),
        };
      })
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.name.localeCompare(b.name, "ru"));
  }

  return {
    businessDay: ctx.businessDay,
    timezone: ctx.timezone,
    team: people,
    birthdays: birthdays
      ? (birthdays.data ?? []).flatMap((b) =>
          b.firstName?.trim()
            ? [{ userId: b.userId, name: b.firstName.trim(), gender: b.gender === "male" || b.gender === "female" ? b.gender : null }]
            : [],
        )
      : null,
    attendance: seeMarks ? { syncedAt: source?.data?.synced_at ?? null } : null,
    turnover: sales
      ? {
          value: sales.data ? effectiveMetrics(sales.data).turnover : null,
          status: sales.data?.status ?? null,
          syncedAt: sales.data?.synced_at ?? null,
        }
      : null,
    loadedAt: new Date().toISOString(),
  };
}

/** Пользователи приложения за сотрудниками ведомости: id сотрудника → id пользователя. */
async function employeeUsers(
  db: ReturnType<typeof asLooseDb>,
  venueId: string,
  employeeIds: string[],
): Promise<Map<string, string>> {
  if (!employeeIds.length) return new Map();
  const { data, error } = await db
    .from<{ id: string; local_user_id: string | null }[]>("payroll_employees")
    .select("id,local_user_id")
    .eq("venue_id", venueId)
    .in("id", employeeIds.slice(0, 200));
  if (error) throw new Error(error.message);
  return new Map((data ?? []).flatMap((e) => (e.local_user_id ? [[e.id, e.local_user_id] as const] : [])));
}
