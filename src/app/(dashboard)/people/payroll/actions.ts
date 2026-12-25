"use server";
import { chunk } from "@/lib/supabase/fetch-all";
import { loadOnShift } from "@/lib/people/staff-presence-server";
import { payrollMonthRange } from "@/lib/payroll/month-range";
import { slimOverviewAccrual } from "@/lib/payroll/accrual-slim";
import { queuePayroll } from "@/lib/payroll/sync";
import { normalizeOfficialExpected, type OfficialExpectedRow } from "@/lib/payroll/official-expected";
import { attendanceReviewRows, countsInAttendanceAttention, needsAttendanceReview } from "@/lib/payroll/attendance-review-rows";
import { validateRates, tipBatch, tipMatch } from "@/lib/payroll/calculate";
import { validDate, addDays, businessDate } from "@/lib/sales/time";
import type {
  AdeskSync,
  PayrollData,
  PaySettings,
  Payment,
  Rates,
} from "@/lib/payroll/types";
import { z } from "zod";
import { actionResult } from "@/lib/actions/result";
import { payrollScope as scope } from "./payroll-scope";
/**
 * Зарплата одного сотрудника — для вкладки «Оплата» в его карточке.
 * Читает только его начисления, записи, выплаты и переносы, а не всё
 * заведение. Права те же, что у `loadPayroll`: запросы идут под RLS.
 */
async function loadEmployeePayrollImpl(userId: string): Promise<PayrollData> {
  z.string().uuid().parse(userId);
  return loadPayrollData(false, userId);
}

/**
 * Сколько выходов ждут проверки по месяцам — для уведомлений в «Расписании»
 * и «Зарплате». Тот же расчёт, что список «На проверке» в «Сверке отметок»
 * (`attendanceReviewRows`), но читаются только нужные месяцы, а не вся
 * история.
 */
async function loadAttendanceAttentionImpl(
  months: string[],
  { home = false }: { home?: boolean } = {},
): Promise<{ month: string; count: number }[]> {
  const list = z.array(z.string().regex(/^\d{4}-\d{2}$/)).min(1).max(3).parse([...new Set(months)]).sort();
  const s = await scope();
  if (!s.permissions.includes("payroll.view")) return [];
  const from = `${list[0]}-01`;
  const last = list[list.length - 1];
  const to = addDays(`${addDays(`${last}-28`, 4).slice(0, 7)}-01`, -1);
  const between = <Q extends { gte: (c: string, v: string) => Q; lte: (c: string, v: string) => Q }>(q: Q) =>
    q.gte("business_date", from).lte("business_date", to);
  const [hours, venue, attendance, shifts, sources, reviews] = await Promise.all([
    s.admin.from<{ day_start_hour: number }>("sales_settings")
      .select("day_start_hour").eq("account_id", s.accountId).eq("venue_id", s.venueId).maybeSingle(),
    s.client.from("venues").select("timezone").eq("id", s.venueId).single(),
    // PostgREST отдаёт не больше 1000 строк за запрос — читаем страницами.
    allPages((a, b) =>
      between(s.db.from<PayrollData["attendance"]>("payroll_attendance").select("*").eq("venue_id", s.venueId))
        .order("id").range(a, b)),
    // Рабочий день может начаться накануне по календарю: берём запас в сутки.
    allPages((a, b) =>
      s.db.from<PayrollData["plannedShifts"]>("schedule_shifts").select("*")
        .eq("venue_id", s.venueId).eq("published", true).not("user_id", "is", null)
        .gte("starts_at", `${addDays(from, -1)}T00:00:00Z`).lt("starts_at", `${addDays(to, 2)}T00:00:00Z`)
        .order("id").range(a, b)),
    between(s.admin.from<PayrollData["sources"]>("payroll_source_days")
      .select("business_date,state,error,synced_at,missing_shifts:source->missing_shifts")
      .eq("account_id", s.accountId).eq("venue_id", s.venueId)),
    between(s.db.from<PayrollData["scheduleReviews"]>("payroll_schedule_reviews").select("*").eq("venue_id", s.venueId)),
  ]);
  for (const r of [hours, venue, attendance, shifts, sources, reviews])
    if (r.error) throw new Error(r.error.message);
  // Счётчик считает без карточек сотрудников (`employees: []`): источник в подписи «нет отметки» —
  // по дате перехода заведения, а должность, которая не отмечает приход, подпись не меняет —
  // сама смена по графику в «На проверке» не попадает (факт по графику, `attendanceReviewRows`).
  const input = {
    attendance: attendance.data ?? [],
    plannedShifts: shifts.data ?? [],
    sources: sources.data ?? [],
    scheduleReviews: reviews.data ?? [],
    employees: [],
    timezone: venue.data?.timezone ?? "Europe/Moscow",
    dayStartHour: hours.data?.day_start_hour ?? 9,
  };
  return list.map((month) => ({
    month,
    count: attendanceReviewRows(input, month)
      // Главная показывает отметки станции без смены отдельным пунктом — там их не считаем
      // второй раз; уведомления «Расписания» и «Зарплаты» совпадают со списком «На проверке».
      .filter(home ? countsInAttendanceAttention : needsAttendanceReview).length,
  }));
}

async function allPages<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<{ data: T[]; error: { message: string } | null }> {
  const rows: T[] = [];
  for (let start = 0; start < 20000; start += 1000) {
    const { data, error } = await page(start, start + 999);
    if (error) return { data: [], error };
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < 1000) return { data: rows, error: null };
  }
  return { data: [], error: { message: "Слишком много записей за период" } };
}

/**
 * Дополнение к обзору «Зарплаты» для выгрузки ведомости: отметки о выходах
 * за месяц (столбец «Часы по отметкам») и модели оплаты (должность в смене
 * на листе «Начисления по дням»). Обзор их не грузит, чтобы не тянуть
 * историю на каждый заход.
 */
async function loadStatementExportDataImpl(
  month: string,
): Promise<Pick<PayrollData, "attendance" | "models">> {
  if (!validDate(month)) throw new Error("Некорректный месяц");
  const s = await scope("payroll.view");
  const from = `${month.slice(0, 7)}-01`;
  const to = addDays(`${addDays(`${month.slice(0, 7)}-28`, 4).slice(0, 7)}-01`, -1);
  const [attendance, models] = await Promise.all([
    allPages((a, b) =>
      s.db.from<PayrollData["attendance"]>("payroll_attendance").select("*")
        .eq("venue_id", s.venueId).gte("business_date", from).lte("business_date", to)
        .order("id").range(a, b)),
    allPages((a, b) =>
      s.db.from<PayrollData["models"]>("payroll_models").select("*")
        .eq("venue_id", s.venueId).order("id").range(a, b)),
  ]);
  if (attendance.error) throw new Error(attendance.error.message);
  if (models.error) throw new Error(models.error.message);
  return { attendance: attendance.data, models: models.data };
}

// Таблицы со столбцом employee_id: для одного сотрудника читаем только его строки.
const EMPLOYEE_TABLES = new Set([
  "attendanceRules",
  "transfers",
  "assignments",
  "legacyPayments",
  "accruals",
  "adjustments",
  "allocations",
]);
// Расчётному листу сотрудника не нужны: сырые отметки, график, касса, события.
const EMPLOYEE_SKIPPED_TABLES = new Set([
  "salaryLinks",
  "scheduleReviews",
  "plannedShifts",
  "attendance",
  "cashbox",
  "events",
  "payments", // читаются ниже по выплатам самого сотрудника
  "adeskSync", // читается ниже по тем же выплатам
]);

async function loadPayrollData(
  overview: boolean,
  employeeUserId?: string,
  month?: string,
): Promise<PayrollData> {
  const s = await scope();
  // Обзор одного месяца: начисления и журнал — только за него (это основной
  // объём, ~2,5 МБ за полгода). Выплаты, разнесения и переносы небольшие и
  // нужны форме выплаты за прошлые месяцы — их читаем целиком.
  const monthRange = overview && month ? payrollMonthRange(month) : null;
  const manager = s.permissions.includes("payroll.view");
  const single = employeeUserId !== undefined;
  // Своя зарплата: раньше октября 2026 учёта в приложении нет (проверка не только в браузере).
  if (!manager && month && month < "2026-10") throw new Error("Раньше октября 2026 учёт в приложении не ведётся");
  const employeesRequest = (async () => {
    // ПИН подменного (и журнал заведения в Quick Resto, где он тоже есть) пользователю не
    // читается (472): строки — его клиентом под RLS, ПИН — сервером, и в браузер он уходит
    // только тому, кто меняет данные сотрудников (как в списке сотрудников).
    let query = s.db
      .from<PayrollData["employees"]>("payroll_employees")
      .select(PAYROLL_EMPLOYEE_COLUMNS)
      .eq("venue_id", s.venueId);
    if (single) query = query.eq("local_user_id", employeeUserId);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    const casualIds = (data ?? []).filter((e) => e.casual).map((e) => e.id);
    const pins = new Map<string, string | null>();
    for (const ids of chunk(casualIds, 200)) {
      const r = await s.admin
        .from<{ id: string; quickresto_pin: string | null }[]>("payroll_employees")
        .select("id,quickresto_pin")
        .eq("venue_id", s.venueId)
        .in("id", ids);
      if (r.error) throw new Error(r.error.message);
      for (const row of r.data ?? []) pins.set(row.id, row.quickresto_pin);
    }
    const showPins = s.permissions.includes("people.edit_staff");
    const employees = (data ?? []).map((e) => ({
      ...e,
      has_quickresto_pin: Boolean(pins.get(e.id)),
      quickresto_pin: showPins ? (pins.get(e.id) ?? null) : null,
    }));
    // «Сейчас на смене» — точка на аватаре, как в «Сотрудниках». Только тому, кто видит
    // всю зарплату: свою карточку сотрудник и так знает. Ошибка чтения даёт пустоту.
    const presence = manager && !single ? await loadOnShift(s.venueId) : null;
    const onShift = presence
      ? (e: { id: string; local_user_id: string | null }) =>
          presence.employeeIds.includes(e.id) ||
          (e.local_user_id !== null && presence.userIds.includes(e.local_user_id))
      : () => false;
    const profileIds = [...new Set(employees.flatMap((e) => e.local_user_id ? [e.local_user_id] : []))];
    if (!profileIds.length) return employees.map((e) => ({ ...e, on_shift: onShift(e) }));
    const photos = await s.client.from("profiles").select("id,avatar_url").in("id", profileIds);
    if (photos.error) throw new Error(photos.error.message);
    const avatars = new Map((photos.data ?? []).map((p) => [p.id, p.avatar_url]));
    return employees.map((e) => ({ ...e, avatar_url: avatars.get(e.local_user_id ?? "") ?? null, on_shift: onShift(e) }));
  })();

  const tables = {
    attendanceRules: "payroll_attendance_rules",
    transfers: "payroll_transfers",
    salaryLinks: "payroll_payment_accruals",
    scheduleReviews: "payroll_schedule_reviews",
    assignments: "payroll_employee_models",
    legacyPayments: "payroll_legacy_payments",
    plannedShifts: "schedule_shifts",
    models: "payroll_models",
    rules: "payroll_rule_versions",
    attendance: "payroll_attendance",
    accruals: "payroll_accruals",
    adjustments: "payroll_adjustments",
    cashbox: "payroll_cashbox",
    payments: "payroll_payments",
    adeskSync: "payroll_adesk_sync",
    allocations: "payroll_allocations",
    events: "payroll_events",
  } as const;
  // The monthly overview uses accruals and payments, including history for opening balances.
  // Raw attendance and rules are read by the detailed screens.
  const overviewTables = new Set(["transfers", "legacyPayments", "accruals", "adjustments", "payments", "adeskSync", "allocations"]);
  // Для одного сотрудника сначала нужен его id: по нему фильтруются таблицы.
  const employeeId = single ? ((await employeesRequest)[0]?.id ?? null) : null;
  const entriesRequest = Promise.all(
    Object.entries(tables).map(async ([key, table]) => {
      if (overview && !overviewTables.has(key)) return [key, []];
      if (single && (EMPLOYEE_SKIPPED_TABLES.has(key) || !employeeId))
        return [key, []];
      if (
        !manager &&
        [
          "plannedShifts",
          "models",
          "rules",
          "cashbox",
          "payments",
          "adeskSync",
          "events",
        ].includes(key)
      )
        return [key, []];
      const rows: unknown[] = [];
      for (let start = 0; start < 20000; start += 1000) {
        let query = s.db
          .from<unknown[]>(table)
          .select("*")
          .eq("venue_id", s.venueId);
        if (single && EMPLOYEE_TABLES.has(key))
          query = query.eq("employee_id", employeeId);
        if (monthRange && (key === "accruals" || key === "adjustments"))
          query = query.gte("business_date", monthRange.from).lt("business_date", monthRange.until);
        const { data, error } = await query
          .order(key === "salaryLinks" ? "accrual_id" : key === "adeskSync" ? "payment_id" : "id")
          .range(start, start + 999);
        if (error) throw new Error(error.message);
        rows.push(...(data ?? []));
        if ((data ?? []).length < 1000) return [key, rows];
      }
      throw new Error("Слишком большая история. Обратитесь к администратору");
    }),
  );
  const metadataRequest = Promise.all([
    s.admin.from<{ day_start_hour: number }>("sales_settings")
      .select("day_start_hour").eq("account_id", s.accountId).eq("venue_id", s.venueId).maybeSingle(),
    s.client.from("venues").select("timezone,name").eq("id", s.venueId).single(),
    // Цвет подразделения — для аватара без фото; без права видеть подразделения приходит пусто.
    s.client.from("roles").select("id,name,departments!roles_department_id_fkey(icon_color)").eq("venue_id", s.venueId).is("archived_at", null),
  ]);
  const managerRequest = manager
    ? loadPayrollManagerData(s, overview || single, !single)
    : null;

  const [entries, employees, [hours, venue, roleRows], managerData] = await Promise.all([
    entriesRequest, employeesRequest, metadataRequest, managerRequest,
  ]);
  if (hours.error) throw new Error(hours.error.message);
  if (roleRows.error) throw new Error(roleRows.error.message);
  const result = Object.fromEntries(entries) as Pick<
    PayrollData,
    keyof typeof tables
  >;
  if (overview) result.accruals = result.accruals.map(slimOverviewAccrual);
  if (result.adjustments.length) {
    // Незаконченные возвраты бонусов, поставленные при удалении записи. Очередь
    // бонусных операций по RLS видна только настройщикам, а статус записи нужен
    // всем, кто её видит: читаем сервером только состояние по записям заведения.
    const returns = await s.admin
      .from<{ adjustment_id: string; state: string }[]>("payroll_bonus_operations")
      .select("adjustment_id,state")
      .eq("account_id", s.accountId)
      .eq("venue_id", s.venueId)
      .eq("operation", "reverse")
      .in("state", ["pending", "reading", "sending", "review"]);
    if (returns.error) throw new Error(returns.error.message);
    const state = new Map((returns.data ?? []).map((r) => [r.adjustment_id, r.state]));
    for (const adjustment of result.adjustments) {
      const current = state.get(adjustment.id);
      if (current) adjustment.bonus_return = current === "review" ? "review" : "pending";
    }
    if (manager) {
      // Комментарии сотрудников без ответа: метка и фильтр журнала. Без права проверки функция
      // отдаёт пусто. Метка необязательна: сбой не должен закрывать всю зарплату.
      const open = await s.db.rpc("payroll_open_comments", {});
      if (open.error) console.error("[payroll] open comments:", open.error.message);
      const comments = new Map(
        ((open.data ?? []) as { adjustment_id: string; comment_id: string }[]).map((c) => [c.adjustment_id, c.comment_id]),
      );
      for (const adjustment of result.adjustments) {
        const comment = comments.get(adjustment.id);
        if (comment) adjustment.open_comment = comment;
      }
    }
  }
  if (manager && single) {
    // Выплаты сотрудника: только те, что закрывают его долг.
    const ids = [...new Set(result.allocations.map((a) => a.payment_id))];
    const payments: Payment[] = [];
    for (let start = 0; start < ids.length; start += 100) {
      const r = await s.db
        .from<Payment[]>("payroll_payments")
        .select("*")
        .eq("venue_id", s.venueId)
        .in("id", ids.slice(start, start + 100));
      if (r.error) throw new Error(r.error.message);
      payments.push(...(r.data ?? []));
    }
    result.payments = payments;
    const sync: AdeskSync[] = [];
    for (let start = 0; start < ids.length; start += 100) {
      const r = await s.db
        .from<AdeskSync[]>("payroll_adesk_sync")
        .select("*")
        .eq("venue_id", s.venueId)
        .in("payment_id", ids.slice(start, start + 100));
      if (r.error) throw new Error(r.error.message);
      sync.push(...(r.data ?? []));
    }
    result.adeskSync = sync;
  }
  if (!manager) {
    const ids = [...new Set(result.allocations.map((a) => a.payment_id))];
    if (ids.length) {
      const r = await s.admin
        .from<Payment[]>("payroll_payments")
        .select("id,kind,state,created_at,occurred_at,bonus_adjustment_id,official_month,agency")
        .eq("account_id", s.accountId)
        .eq("venue_id", s.venueId)
        .in("id", ids);
      if (r.error) throw new Error(r.error.message);
      result.payments = (r.data ?? []).map((p) => ({
        ...p,
        transaction_id: null,
        cashbox_id: null,
        note: "Выплата сотруднику",
        amount: result.allocations
          .filter((a) => a.payment_id === p.id)
          .reduce((sum, a) => sum + Number(a.amount), 0),
      }));
    }
  }
  // Ожидаемая официальная часть: RPC сам режет по активному заведению и правам
  // (без права — только свои строки). Как и остальные чтения, при ошибке бросаем.
  const asOf = businessDate(new Date(), venue.data?.timezone ?? "Europe/Moscow", hours.data?.day_start_hour ?? 9);
  const expected = await s.db.rpc("payroll_official_expected", {
    p_from: "2000-01-01",
    p_to: `${asOf.slice(0, 7)}-01`,
  });
  if (expected.error) throw new Error(expected.error.message);
  const officialExpected = normalizeOfficialExpected(expected.data as OfficialExpectedRow[] | null, single ? employeeId : undefined);
  // Должности, которые не отмечают приход (миграция 492): источник прихода по умолчанию — «по графику».
  // RPC сам проверяет право на зарплату: без сотрудника (null) требует право на всю команду, поэтому
  // тому, кто видит только своё, — строки по его id (RLS отдал ему в `employees` только себя).
  // Своя зарплата без карточки — строк нет.
  const markScopes = single ? (employeeId ? [employeeId] : []) : manager ? [null] : employees.map((e) => e.id);
  const roleMarkRules: NonNullable<PayrollData["roleMarkRules"]> = [];
  if (!overview) {
    for (const id of markScopes) {
      const marks = await s.db.rpc("payroll_role_mark_rules", { p_venue: s.venueId, p_employee: id });
      if (marks.error) throw new Error(marks.error.message);
      roleMarkRules.push(...((marks.data ?? []) as typeof roleMarkRules));
    }
  }
  const settings = managerData?.settings ?? null;
  // Own-salary access needs only this public policy date, not finance settings.
  let experienceStartsOn = settings?.experience_starts_on ?? null;
  let accountingStartsOn = settings?.starts_on ?? null;
  if (!manager && employees.length) {
    // Сотруднику настройки заведения не видны, но дата начала учёта нужна, чтобы
    // он мог открыть предыдущие месяцы (в обзоре, где грузится один месяц).
    const policy = await s.admin.from<{ experience_starts_on: string | null; starts_on: string | null }>("payroll_settings")
      .select("experience_starts_on,starts_on").eq("account_id",s.accountId).eq("venue_id",s.venueId).maybeSingle();
    if (policy.error) throw new Error(policy.error.message);
    if (!overview) experienceStartsOn = policy.data?.experience_starts_on ?? null;
    accountingStartsOn = policy.data?.starts_on ?? null;
  }
  return {
    roles: (roleRows.data ?? []).map((r) => ({ id: r.id, name: r.name })),
    experienceStartsOn,
    accountingStartsOn,
    asOfDate: businessDate(new Date(), venue.data?.timezone ?? "Europe/Moscow", hours.data?.day_start_hour ?? 9),
    venueId: s.venueId,
    venueName: venue.data?.name ?? null,
    userId: s.user.id,
    timezone: venue.data?.timezone ?? "Europe/Moscow",
    dayStartHour: hours.data?.day_start_hour ?? 9,
    permissions: s.permissions,
    settings,
    employees: employees.map(e => {
      const role = roleRows.data?.find(r => r.id === e.role_id);
      return { ...e, role_name: role?.name ?? e.role_name, department_color: role?.departments?.icon_color ?? null };
    }),
    ...result,
    roleMarkRules,
    officialExpected,
    sources: managerData?.sources ?? [],
    banks: managerData?.banks ?? [],
    categories: managerData?.categories ?? [],
    staff: managerData?.staff ?? [],
    financeTransactions: managerData?.financeTransactions ?? [],
    officialEmployments: managerData?.officialEmployments ?? [],
  };
}
async function loadPayrollManagerData(
  s: Awaited<ReturnType<typeof scope>>,
  overview: boolean,
  withFinance = true,
  withOfficial = true,
) {
  const [settings, sources, banks, categories, staff, financeTransactions, officialEmployments] = await Promise.all([
    s.db.from<PaySettings>("payroll_settings").select("*").eq("venue_id", s.venueId).maybeSingle(),
    overview ? null : s.admin.from<PayrollData["sources"]>("payroll_source_days")
      .select("business_date,state,error,synced_at,missing_shifts:source->missing_shifts")
      .eq("account_id", s.accountId).eq("venue_id", s.venueId).order("business_date", { ascending: false }),
    s.client.from("bank_accounts").select("id,name,legal_entity_id,type")
      .eq("account_id", s.accountId).eq("is_active", true).eq("currency", "RUB")
      .or(`venue_id.is.null,venue_id.eq.${s.venueId}`),
    overview ? null : s.client.from("finance_categories").select("id,name")
      .eq("account_id", s.accountId).eq("type", "expense").is("archived_at", null),
    !overview && s.permissions.includes("payroll.configure") ? loadPayrollStaff(s) : [],
    withFinance ? loadPayrollFinanceTransactions(s) : [],
    withOfficial ? loadOfficialEmployments(s) : [],
  ]);
  for (const result of [settings, sources, banks, categories]) {
    if (result?.error) throw new Error(result.error.message);
  }
  return {
    settings: settings.data,
    sources: sources?.data ?? [],
    banks: banks.data ?? [],
    categories: categories?.data ?? [],
    staff,
    financeTransactions,
    officialEmployments,
  };
}

/**
 * Периоды официального оформления заведения — для «Официальная часть» в форме
 * выплаты (в том числе повтор после удаления и месяцы до начала автоматических
 * выплат, которых нет в ожидаемой части). Вторично: без них форма просто не
 * предложит переключатель, поэтому ошибка чтения не роняет экран.
 */
async function loadOfficialEmployments(
  s: Awaited<ReturnType<typeof scope>>,
): Promise<NonNullable<PayrollData["officialEmployments"]>> {
  const r = await s.db
    .from<NonNullable<PayrollData["officialEmployments"]>>("payroll_official_employments")
    .select("id,employee_id,starts_on,ends_on,agency")
    .eq("account_id", s.accountId)
    .eq("venue_id", s.venueId)
    .is("archived_at", null)
    .order("starts_on")
    .limit(1000);
  if (r.error) {
    console.error("official employments unavailable:", r.error.message);
    return [];
  }
  return r.data ?? [];
}

async function loadPayrollStaff(s: Awaited<ReturnType<typeof scope>>): Promise<PayrollData["staff"]> {
  const members = await s.client
    .from("user_venue_roles").select("user_id")
    .eq("venue_id", s.venueId).eq("status", "active").is("fired_at", null);
  const ids = (members.data ?? []).map((row) => row.user_id);
  if (!ids.length) return [];
  const profiles = await s.client.from("profiles").select("id,first_name,last_name").in("id", ids);
  return (profiles.data ?? []).map((row) => ({
    user_id: row.id,
    name: `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim(),
  }));
}

async function loadPayrollFinanceTransactions(s: Awaited<ReturnType<typeof scope>>): Promise<NonNullable<PayrollData["financeTransactions"]>> {
  const categories = await s.db.from<{ id: string; name: string }[]>("finance_categories")
    .select("id,name,finance_category_groups!inner()")
    .eq("account_id", s.accountId).eq("finance_category_groups.account_id", s.accountId)
    .eq("finance_category_groups.is_payroll", true);
  if (categories.error) throw new Error(categories.error.message);
  const names = new Map((categories.data ?? []).map((row) => [row.id, row.name]));
  if (!names.size) return [];

  const rows: NonNullable<PayrollData["financeTransactions"]> = [];
  for (let offset = 0; offset < 20000; offset += 1000) {
    const transactions = await s.db.from<Omit<(typeof rows)[number], "category_name">[]>("transactions")
      .select("id,date,amount,description,deleted_at,category_id")
      .eq("account_id", s.accountId).eq("venue_id", s.venueId).eq("type", "expense")
      .in("category_id", [...names.keys()]).order("id").range(offset, offset + 999);
    if (transactions.error) throw new Error(transactions.error.message);
    rows.push(...(transactions.data ?? []).map((row) => ({
      ...row, category_name: names.get(row.category_id ?? "") ?? "ФОТ",
    })));
    if ((transactions.data?.length ?? 0) < 1000) return rows;
  }
  throw new Error("Слишком большая история финансовых операций");
}

async function saveExperienceStartImpl(input: {
  startsOn: string;
  version: number;
  requestKey: string;
  reason: string;
  venueId: string;
}) {
  const parsed = z.object({
    startsOn: z.string().refine(validDate, "Проверьте дату начала начисления"),
    version: z.number().int().min(0),
    requestKey: z.string().uuid(),
    reason: z.string().trim().min(3).max(1000),
    venueId: z.string().uuid(),
  }).parse(input);
  const s = await scope("payroll.configure");
  if (s.venueId !== parsed.venueId) throw new Error("Заведение изменилось. Откройте настройки заново");
  const result = await s.db.rpc("payroll_set_experience_start", {
    p_date: parsed.startsOn,
    p_version: parsed.version,
    p_request: parsed.requestKey,
    p_reason: parsed.reason,
    p_expected_venue: parsed.venueId,
  });
  if (result.error) throw new Error(result.error.message);
}

async function payrollCommandImpl(
  action: string,
  input: Record<string, unknown>,
) {
  const permissions: Record<string, string> = {
    employee: "payroll.configure",
    rule: "payroll.configure",
    initialize: "payroll.configure",
    model: "payroll.configure",
    new_employee: "payroll.configure",
    settings: "payroll.configure",
    attendance: "payroll.review",
    missing_shift: "payroll.review",
    adjustment: "payroll.review",
    approve_adjustment: "payroll.approve",
  };
  if (!permissions[action]) throw new Error("Неизвестное действие");
  const s = await scope(permissions[action]);
  if (action === "rule") validateRates(input.rates as Rates);
  const r = await s.db.rpc("payroll_command", {
    p_action: action,
    p_input: input,
  });
  if (r.error) throw new Error(r.error.message);
  if (
    [
      "attendance",
      "missing_shift",
      "adjustment",
      "approve_adjustment",
      "employee",
      "rule",
      "settings",
      "new_employee",
    ].includes(action)
  ) {
    const days = await s.admin
      .from<{ business_date: string }[]>("payroll_source_days")
      .select("business_date")
      .eq("venue_id", s.venueId)
      .eq("account_id", s.accountId)
      .eq("state", "complete");
    if (days.error)
      throw new Error(
        "Изменение сохранено, но пересчёт не поставлен в очередь. Обновите период вручную.",
      );
    let target = ["adjustment", "missing_shift"].includes(action)
      ? String(input.date)
      : null;
    if (action === "attendance" || action === "approve_adjustment") {
      const item = await s.admin
        .from<{ business_date: string }>(
          action === "attendance"
            ? "payroll_attendance"
            : "payroll_adjustments",
        )
        .select("business_date")
        .eq("id", input.id)
        .eq("venue_id", s.venueId)
        .eq("account_id", s.accountId)
        .single();
      if (item.error)
        throw new Error("Изменение сохранено. Обновите период вручную.");
      target = item.data?.business_date ?? null;
    }
    const cutoff = String(input.valid_from ?? input.hired_on ?? "");
    const dates = (days.data ?? [])
      .filter(
        (d) =>
          (!target ||
            d.business_date === target ||
            (action === "attendance" &&
              d.business_date === addDays(target, 1))) &&
          (!cutoff || d.business_date >= cutoff),
      )
      .map((d) => d.business_date);
    await queuePayroll(s.accountId, s.venueId, dates);
  }
  return r.data;
}
const attendanceDecisionSchema = z.object({
  decision: z.enum(["confirm", "ignore"]),
  reason: z.string().trim().min(3, "Укажите основание").max(1000),
  items: z
    .array(
      z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("attendance"),
          id: z.string().uuid(),
          version: z.number().int(),
        }),
        z.object({
          kind: z.literal("shift"),
          id: z.string().uuid(),
          version: z.number().int().positive(),
          synced_at: z.string().datetime({ offset: true }),
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          starts_at: z.string(),
          ends_at: z.string(),
          user_id: z.string().uuid(),
        }),
      ]),
    )
    .min(1)
    .max(200),
});
export type AttendanceDecisionInput = z.input<typeof attendanceDecisionSchema>;
export type AttendanceDecisionResult = {
  done: string[];
  failed: { id: string; message: string }[];
  /** Решения сохранены, но пересчёт не поставлен: показать, а не терять решения. */
  warning?: string;
};
/**
 * Решение «Сверки отметок» по одной или нескольким строкам. Отметка Quick
 * Resto — проверка факта (подтвердить / не учитывать); смена без отметки —
 * «засчитать по графику» или «подтвердить невыход». Каждая строка — своя
 * транзакция с теми же проверками, что и при решении из панели: ошибка одной
 * строки не откатывает остальные. Пересчёт затронутых дней ставится один раз.
 */
async function reviewAttendanceDecisionsImpl(
  input: AttendanceDecisionInput,
): Promise<AttendanceDecisionResult> {
  const value = attendanceDecisionSchema.parse(input);
  const s = await scope("payroll.review");
  const result: AttendanceDecisionResult = { done: [], failed: [] };
  const touched = new Set<string>();
  const marks = value.items.filter((item) => item.kind === "attendance");
  const shifts = value.items.filter((item) => item.kind === "shift");
  const run = async (id: string, call: () => PromiseLike<{ error: { message: string } | null }>) => {
    const { error } = await call();
    if (error) result.failed.push({ id, message: error.message });
    else result.done.push(id);
    return !error;
  };
  for (const item of marks)
    await run(item.id, () =>
      s.db.rpc("payroll_command", {
        p_action: "attendance",
        p_input: {
          id: item.id,
          version: item.version,
          status: value.decision === "confirm" ? "confirmed" : "ignored",
          reason: value.reason,
        },
      }),
    );
  for (const item of shifts) {
    // «Засчитать» смену без отметки — то же решение, что в расписании: оно
    // само переводит день в пересчёт. Невыход пересчитываем ниже.
    const ok = await run(item.id, () =>
      value.decision === "confirm"
        ? s.db.rpc("payroll_review_schedule_shift", {
            p_shift: item.id,
            p_version: item.version,
            p_synced_at: item.synced_at,
            p_decision: "include",
            p_reason: value.reason,
          })
        : s.db.rpc("payroll_command", {
            p_action: "missing_shift",
            p_input: {
              id: item.id,
              date: item.date,
              starts_at: item.starts_at,
              ends_at: item.ends_at,
              user_id: item.user_id,
              reason: value.reason,
            },
          }),
    );
    if (ok && value.decision === "ignore") touched.add(item.date);
  }
  try {
    await queueDecidedDays(s, marks.filter((item) => result.done.includes(item.id)), touched);
  } catch (error) {
    result.warning = `Решения сохранены, но пересчёт не поставлен в очередь: ${
      error instanceof Error ? error.message : "ошибка"
    }. Обновите период вручную.`;
  }
  return result;
}
async function queueDecidedDays(
  s: Awaited<ReturnType<typeof scope>>,
  doneMarks: { id: string }[],
  touched: Set<string>,
) {
  if (doneMarks.length) {
    const facts = await s.admin
      .from<{ business_date: string }[]>("payroll_attendance")
      .select("business_date")
      .in("id", doneMarks.map((item) => item.id))
      .eq("venue_id", s.venueId)
      .eq("account_id", s.accountId);
    if (facts.error) throw new Error(facts.error.message);
    // Отметка, перешедшая через границу дня, влияет и на следующий день.
    for (const fact of facts.data ?? []) {
      touched.add(fact.business_date);
      touched.add(addDays(fact.business_date, 1));
    }
  }
  if (!touched.size) return;
  const days = await s.admin
    .from<{ business_date: string }[]>("payroll_source_days")
    .select("business_date")
    .eq("venue_id", s.venueId)
    .eq("account_id", s.accountId)
    .eq("state", "complete")
    .in("business_date", [...touched]);
  if (days.error) throw new Error(days.error.message);
  const dates = (days.data ?? []).map((day) => day.business_date);
  if (dates.length) await queuePayroll(s.accountId, s.venueId, dates);
}
/**
 * Колонки payroll_employees, открытые пользователю (472): все, кроме ПИНа подменного и журнала Quick Resto.
 * Список ручной: новую колонку payroll_employees добавить и сюда, и в её миграции —
 * `grant select (<колонка>) on public.payroll_employees to anon, authenticated` (иначе «Зарплата»
 * её не увидит, а `select("*")` пользовательским клиентом падает с permission denied).
 */
const PAYROLL_EMPLOYEE_COLUMNS =
  "id,account_id,venue_id,quickresto_id,name,local_user_id,role_name,model_id,hired_on,experience_offset_months,active,opening_balance,opening_confirmed,role_id,quickresto_guest_id,quickresto_bonus_account_id,casual,quickresto_lease_until,payout_schedule";

export async function refreshPayroll(from: string, to: string) {
  const s = await scope("payroll.sync");
  const sales = await s.admin
    .from<{ timezone: string; day_start_hour: number }>("sales_settings")
    .select("timezone,day_start_hour")
    .eq("account_id", s.accountId)
    .eq("venue_id", s.venueId)
    .single();
  if (sales.error || !sales.data)
    throw new Error("Настройте финансовые смены заведения");
  const today = businessDate(
    new Date(),
    sales.data.timezone,
    sales.data.day_start_hour,
  );
  if (validDate(to) && to > today) to = today;
  if (!validDate(from) || !validDate(to) || from > to || to > today)
    throw new Error("Укажите прошедший период");
  const dates = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    dates.push(d);
    if (dates.length > 366) throw new Error("Не более 366 дней за запуск");
  }
  await queuePayroll(s.accountId, s.venueId, dates);
  return dates.length;
}
const paymentSchema = z.object({
  request_key: z.string().uuid(),
  kind: z.enum(["salary", "advance"]),
  bank_account_id: z.string().uuid(),
  category_id: z.string().uuid(),
  date: z.string().datetime({ offset: true }),
  note: z.string().max(2000),
  amount: z.number().positive().max(1e9),
  allocations: z
    .array(
      z.object({
        employee_id: z.string().uuid(),
        month: z.string().regex(/^\d{4}-\d{2}-01$/),
        amount: z.number().nonnegative(),
        settled_amount: z.number().nonnegative(),
      }),
    )
    .min(1)
    .max(500),
});
export async function postPayrollPayment(input: unknown) {
  const s = await scope("payroll.pay"),
    p = paymentSchema.parse(input);
  const r = await s.db.rpc("payroll_post_payment", { p_input: p });
  if (r.error) throw new Error(r.error.message);
  return r.data;
}
const individualPaymentsSchema = z
  .object({
    request_key: z.string().uuid(),
    bank_account_id: z.string().uuid(),
    month: z
      .string()
      .regex(/^\d{4}-\d{2}-01$/)
      .optional(),
    date: z.string().datetime({ offset: true }),
    note: z.string().max(2000),
    recipients: z
      .array(
        z.object({
          employee_id: z.string().uuid(),
          month: z
            .string()
            .regex(/^\d{4}-\d{2}-01$/)
            .optional(),
          amount: z
            .number()
            .positive()
            .max(1e9)
            .refine(
              (v) => Math.abs(v * 100 - Math.round(v * 100)) < 0.00001,
              "Не больше двух знаков после запятой",
            ),
        }),
      )
      .min(1)
      .max(500),
  })
  .refine(
    (value) => value.recipients.every((r) => r.month || value.month),
    "Укажите месяц расчёта для каждого сотрудника",
  );
async function recordIndividualPaymentsImpl(input: unknown) {
  const s = await scope("payroll.pay"),
    p = individualPaymentsSchema.parse(input);
  const result = await s.db.rpc("payroll_record_payments", { p_input: p });
  if (result.error) throw new Error(result.error.message);
  return result.data;
}
const officialMoney = z
  .number({ invalid_type_error: "Укажите сумму на руки и оклад с налогом" })
  .positive("Укажите сумму на руки и оклад с налогом")
  .max(1e9, "Слишком большая сумма")
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 0.00001, "Не больше двух знаков после запятой");
const officialPaymentSchema = z
  .object({
    employment_id: z.string().uuid("Официальное оформление не найдено"),
    month: z.string().regex(/^\d{4}-\d{2}-01$/, "Укажите месяц официальной выплаты"),
    gross: officialMoney,
    net: officialMoney,
    // Через агентство счёта нет (null); обычную официальную выплату без счёта не примет база.
    bank_account_id: z.string().uuid("Выберите расчётный счёт").nullable(),
    date: z.string().datetime({ offset: true, message: "Укажите дату выплаты" }),
  })
  .refine((v) => Math.round(v.net * 100) <= Math.round(v.gross * 100), "Сумма на руки больше оклада с налогом");
/**
 * Ручная официальная выплата: повтор после удаления или прошлые месяцы.
 * Для оформления «Платит агентство» — запись «Получено через агентство»
 * (сумма = на руки, без счёта).
 * Права (`payroll.pay` + `finance.create_transaction`), расчётный счёт и
 * «одна выплата за месяц» проверяет база; журнал пишет она же.
 */
async function recordOfficialPaymentImpl(input: z.input<typeof officialPaymentSchema>) {
  const s = await scope("payroll.pay");
  if (!s.permissions.includes("finance.create_transaction")) throw new Error("Нет доступа к финансовым операциям");
  const p = officialPaymentSchema.parse(input);
  const r = await s.db.rpc("payroll_record_official_payment", { p_input: p });
  if (r.error) throw new Error(r.error.message);
  return r.data as string;
}
const changeOfficialAccountSchema = z.object({
  paymentIds: z.array(z.string().uuid()).min(1, "Выберите официальные выплаты").max(500, "Не больше 500 выплат за раз"),
  bankAccountId: z.string().uuid("Выберите расчётный счёт"),
});
/**
 * Перенос официальных выплат на другой расчётный счёт: база удаляет прежнюю
 * операцию и проводит ту же выплату с нового счёта, одной строкой журнала.
 */
async function changeOfficialPaymentsAccountImpl(input: z.input<typeof changeOfficialAccountSchema>) {
  const s = await scope("payroll.pay");
  if (!s.permissions.includes("finance.create_transaction")) throw new Error("Нет доступа к финансовым операциям");
  if (!s.permissions.includes("finance.delete_transaction"))
    throw new Error("Нет доступа к отмене финансовой операции");
  const p = changeOfficialAccountSchema.parse(input);
  const r = await s.db.rpc("payroll_official_change_account", {
    p_input: { payment_ids: [...new Set(p.paymentIds)], bank_account_id: p.bankAccountId },
  });
  if (r.error) throw new Error(r.error.message);
  return (r.data ?? []) as string[];
}
async function reconcileTipsImpl(
  date: string,
  bankId: string,
  categoryId: string,
  reason = "",
) {
  const s = await scope("payroll.pay");
  z.string().uuid().parse(bankId);
  z.string().uuid().parse(categoryId);
  if (!validDate(date)) throw new Error("Некорректный день");
  const d = await loadPayrollData(false);
  const accruals = d.accruals.filter(
      (a) => a.business_date === date && a.tips > 0,
    ),
    cash = d.cashbox.filter(
      (c) => c.business_date === date && ["review", "ready"].includes(c.state),
    );
  if (!d.settings || !cash.length) throw new Error("Нет инкассации чаевых");
  if (
    d.sources.find((x) => x.business_date === date)?.state !== "complete" ||
    d.attendance.some(
      (a) =>
        a.business_date === date &&
        !["confirmed", "ignored"].includes(a.status),
    )
  )
    throw new Error("Сначала проверьте состав команды");
  const totalCash = cash.reduce((sum, c) => sum + Number(c.amount), 0),
    match = tipMatch(accruals, totalCash, Number(d.settings.tip_tolerance));
  if (
    (!match.matches || cash.some((c) => c.recognition === "ambiguous")) &&
    reason.trim().length < 3
  )
    throw new Error("Расхождение требует подтверждения с причиной");
  if (!accruals.length || accruals.some((a) => a.issues.length))
    throw new Error("Начисления ещё не проверены");
  if (
    d.payments.some(
      (p) =>
        p.kind === "tips" &&
        p.state === "posted" &&
        d.allocations.some(
          (a) =>
            a.payment_id === p.id &&
            accruals.some((c) => c.id === a.accrual_id),
        ),
    )
  )
    throw new Error(
      "Чаевые за этот день уже учтены; дополнительную инкассацию нужно сверить отдельно",
    );
  // One database transaction posts all withdrawals for the day. The final withdrawal
  // carries the daily rounding difference so the tolerance is never applied per receipt.
  const batch = tipBatch(
    date,
    accruals,
    cash,
    () => bankId,
    categoryId,
    reason,
  );
  const r = await s.db.rpc("payroll_post_tip_batch", {
    p_input: { date, payments: batch, reason },
  });
  if (r.error) throw new Error(r.error.message);
  return r.data;
}
/** Sends a payout to Adesk again after its cause (mapping, a duplicate) was fixed. */
async function retryPayrollAdeskSyncImpl(paymentId: string) {
  const s = await scope("payroll.pay");
  z.string().uuid().parse(paymentId);
  const r = await s.db.rpc("payroll_retry_adesk_sync", { p_payment: paymentId });
  if (r.error) throw new Error(r.error.message);
}
async function cancelPayrollPaymentImpl(paymentId: string) {
  const s = await scope("payroll.pay");
  z.string().uuid().parse(paymentId);
  const r = await s.db.rpc("payroll_cancel_payment", { p_id: paymentId });
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

async function confirmLegacyPaymentImpl(
  id: string,
  bankId: string,
  categoryId: string,
) {
  const s = await scope("payroll.pay");
  if (!s.permissions.includes("payroll.approve"))
    throw new Error("Нет доступа к подтверждению истории");
  for (const value of [id, bankId, categoryId]) z.string().uuid().parse(value);
  const r = await s.db
    .from<import("@/lib/payroll/types").LegacyPayment>(
      "payroll_legacy_payments",
    )
    .select("*")
    .eq("id", id)
    .eq("account_id", s.accountId)
    .eq("venue_id", s.venueId)
    .single();
  if (r.error || !r.data) throw new Error("Запись недоступна");
  const p = r.data;
  const posted = await s.db.rpc("payroll_post_payment", {
    p_input: {
      request_key: p.id,
      legacy_evidence_id: p.id,
      kind: p.kind,
      amount: Number(p.amount),
      bank_account_id: bankId,
      category_id: categoryId,
      date: p.occurred_at,
      note: `Подтверждённая выплата за ${p.month.slice(0, 7)}`,
      allocations: [
        {
          employee_id: p.employee_id,
          month: p.month,
          amount: Number(p.amount),
          settled_amount: Number(p.amount),
        },
      ],
    },
  });
  if (posted.error) throw new Error(posted.error.message);
  return posted.data;
}

// Rule configuration is independent of access to employees' earnings and payments.
async function loadPayrollRulesImpl(): Promise<PayrollData> {
  const s = await scope("payroll.configure");
  const results = await Promise.all([
    s.admin
      .from<PayrollData["models"]>("payroll_models")
      .select("*")
      .eq("account_id", s.accountId)
      .eq("venue_id", s.venueId),
    s.admin
      .from<PayrollData["rules"]>("payroll_rule_versions")
      .select("*")
      .eq("account_id", s.accountId)
      .eq("venue_id", s.venueId),
    s.admin
      .from<PayrollData["employees"]>("payroll_employees")
      .select(
        "id,account_id,venue_id,quickresto_id,name,local_user_id,role_id,role_name,model_id,hired_on,experience_offset_months,active",
      )
      .eq("account_id", s.accountId)
      .eq("venue_id", s.venueId),
    s.admin
      .from<PaySettings>("payroll_settings")
      .select("*")
      .eq("account_id", s.accountId)
      .eq("venue_id", s.venueId)
      .maybeSingle(),
    s.admin
      .from<{ kkm_id: number }[]>("payroll_cashbox")
      .select("kkm_id")
      .eq("account_id", s.accountId)
      .eq("venue_id", s.venueId),
    s.db
      .from<PayrollData["banks"]>("bank_accounts")
      .select("id,name,legal_entity_id,type")
      .eq("account_id", s.accountId)
      .eq("is_active", true)
      .eq("currency", "RUB")
      .or(`venue_id.is.null,venue_id.eq.${s.venueId}`),
    s.db
      .from<PayrollData["categories"]>("finance_categories")
      .select("id,name")
      .eq("account_id", s.accountId)
      .eq("type", "expense")
      .is("archived_at", null),
    s.admin
      .from<{ user_id: string }[]>("user_venue_roles")
      .select("user_id")
      .eq("venue_id", s.venueId)
      .eq("status", "active")
      .is("fired_at", null),
  ]);
  for (const r of results) if (r.error) throw new Error(r.error.message);
  const members = results[7].data ?? [];
  let staff: PayrollData["staff"] = [];
  if (members.length) {
    const profiles = await s.admin
      .from<
        { id: string; first_name: string | null; last_name: string | null }[]
      >("profiles")
      .select("id,first_name,last_name")
      .in(
        "id",
        members.map((m) => m.user_id),
      );
    if (profiles.error) throw new Error(profiles.error.message);
    staff = (profiles.data ?? []).map((p) => ({
      user_id: p.id,
      name: `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim(),
    }));
  }
  const [roleRows, upsellRows] = await Promise.all([
    s.client.from("roles").select("id,name,department_id").eq("venue_id",s.venueId).is("archived_at",null),
    s.admin.from<{ department_id: string }[]>("sales_upsell_departments").select("department_id")
      .eq("account_id", s.accountId).eq("venue_id", s.venueId),
  ]);
  if(roleRows.error) throw new Error(roleRows.error.message);
  if(upsellRows.error) throw new Error(upsellRows.error.message);
  return {
    roles: roleRows.data ?? [],
    upsellDepartments: (upsellRows.data ?? []).map((r) => r.department_id),
    venueId: s.venueId,
    timezone: "Europe/Moscow",
    dayStartHour: 9,
    scheduleReviews: [],
    userId: s.user.id,
    permissions: s.permissions,
    models: results[0].data ?? [],
    rules: results[1].data ?? [],
    employees: (results[2].data ?? []).map((e) => ({
      ...e,
      role_name:roleRows.data?.find(r=>r.id===e.role_id)?.name??e.role_name,
      opening_balance: 0,
      opening_confirmed: false,
    })),
    settings: results[3].data,
    staff,
    banks: results[5].data ?? [],
    categories: results[6].data ?? [],
    cashbox: [...new Set((results[4].data ?? []).map((c) => c.kkm_id))].map(
      (kkm_id) => ({ kkm_id }) as PayrollData["cashbox"][number],
    ),
    assignments: [],
    salaryLinks: [],
    attendance: [],
    accruals: [],
    transfers: [],
    adjustments: [],
    payments: [],
    legacyPayments: [],
    allocations: [],
    sources: [],
    events: [],
    plannedShifts: [],
  };
}

async function transferPayrollImpl(input: Record<string, unknown>) {
  const s = await scope("payroll.review");
  const result = await s.db.rpc("payroll_transfer", { p_input: input });
  if (result.error) throw new Error(result.error.message);
  return result.data;
}
async function cancelPayrollTransferImpl(id: string) {
  const s = await scope("payroll.review");
  const result = await s.db.rpc("payroll_cancel_transfer", { p_id: id });
  if (result.error) throw new Error(result.error.message);
}

async function loadPayrollTransactionDetailsImpl(id: string) {
  z.string().uuid().parse(id);
  const s = await scope("payroll.view");
  const result = await s.client
    .from("transactions")
    .select(
      "id,public_id,date,amount,currency,description,bank_account_id,category_id,deleted_at",
    )
    .eq("id", id)
    .eq("account_id", s.accountId)
    .eq("venue_id", s.venueId)
    .eq("type", "expense")
    .maybeSingle();
  if (result.error) throw new Error(result.error.message);
  if (!result.data) throw new Error("Транзакция недоступна");
  const tx = result.data;
  const [bank, category] = await Promise.all([
    s.client
      .from("bank_accounts")
      .select("name")
      .eq("id", tx.bank_account_id)
      .eq("account_id", s.accountId)
      .maybeSingle(),
    tx.category_id
      ? s.client
          .from("finance_categories")
          .select("name")
          .eq("id", tx.category_id)
          .eq("account_id", s.accountId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (bank.error || category.error)
    throw new Error(bank.error?.message ?? category.error?.message);
  return {
    ...tx,
    bankName: bank.data?.name ?? "Счёт недоступен",
    categoryName: category.data?.name ?? "Без статьи",
  };
}

async function queueChangedConditions(s:Awaited<ReturnType<typeof scope>>,from:string) {
 const days=await s.admin.from<{business_date:string}[]>("payroll_source_days").select("business_date").eq("account_id",s.accountId).eq("venue_id",s.venueId).eq("state","complete");
 if(days.error) throw new Error("Условия сохранены. Не удалось запланировать пересчёт: обновите период вручную.");
 await queuePayroll(s.accountId,s.venueId,(days.data??[]).filter(d=>d.business_date>=from).map(d=>d.business_date));
}
async function saveRoleCompensationImpl(roleId:string,input:Record<string,unknown>,expectedRuleId:string|null) {
 const s=await scope("payroll.configure");
 if(!validDate(String(input.valid_from))) throw new Error("Укажите дату начала действия");
 validateRates(input.rates as Rates);
 const result=await s.db.rpc("payroll_save_role_rule",{p_role_id:roleId,p_input:input,p_expected_rule_id:expectedRuleId});
 if(result.error) throw new Error(result.error.message);
 await queueChangedConditions(s,String(input.valid_from));
 return result.data;
}
async function assignPayrollPositionImpl(employeeId:string,roleId:string,from:string) {
 const data=await assignPayrollPositionOnly(employeeId,roleId,from);
 await requeuePayrollFrom(from);
 return data;
}
/** Только запись должности (RPC) без постановки пересчёта: вызывающий сам решает, что делать при сбое очереди. */
export async function assignPayrollPositionOnly(employeeId:string,roleId:string,from:string) {
 const s=await scope("payroll.configure");
 if(!validDate(from)) throw new Error("Укажите дату начала действия");
 const result=await s.db.rpc("payroll_assign_position",{p_employee_id:employeeId,p_role_id:roleId,p_valid_from:from});
 if(result.error) throw new Error(result.error.message);
 return result.data;
}
export async function requeuePayrollFrom(from:string) {
 const s=await scope("payroll.configure");
 await queueChangedConditions(s,from);
}

// Действия возвращают ошибку текстом, а не исключением: в рабочей сборке Next.js
// заменяет текст брошенного исключения английской заглушкой (см. lib/actions/result).
export async function loadPayroll() {
  return actionResult(() => loadPayrollData(false), "Не удалось загрузить данные о зарплате");
}
/** Обзор зарплаты. С месяцем («YYYY-MM») — начисления и журнал только за него; без — вся история (план выплат). */
export async function loadPayrollOverview(month?: string) {
  return actionResult(() => loadPayrollData(true, undefined, month), "Не удалось загрузить данные о зарплате");
}
export async function loadEmployeePayroll(userId: string) {
  return actionResult(() => loadEmployeePayrollImpl(userId), "Не удалось загрузить зарплату сотрудника");
}
export async function loadAttendanceAttention(months: string[], options: { home?: boolean } = {}) {
  return actionResult(() => loadAttendanceAttentionImpl(months, { home: options.home === true }), "Не удалось загрузить отметки на проверке");
}
export async function loadStatementExportData(month: string) {
  return actionResult(() => loadStatementExportDataImpl(month), "Не удалось подготовить выгрузку ведомости");
}
export async function saveExperienceStart(input: Parameters<typeof saveExperienceStartImpl>[0]) {
  return actionResult(() => saveExperienceStartImpl(input), "Не удалось сохранить дату начала стажа");
}
export async function payrollCommand(action: string, input: Record<string, unknown>) {
  return actionResult(() => payrollCommandImpl(action, input), "Не удалось сохранить изменение");
}
export async function reviewAttendanceDecisions(input: AttendanceDecisionInput) {
  return actionResult(() => reviewAttendanceDecisionsImpl(input), "Не удалось сохранить решения по отметкам");
}
export async function recordIndividualPayments(input: unknown) {
  return actionResult(() => recordIndividualPaymentsImpl(input), "Не удалось провести выплату");
}
export async function recordOfficialPayment(input: z.input<typeof officialPaymentSchema>) {
  return actionResult(() => recordOfficialPaymentImpl(input), "Не удалось провести официальную выплату");
}
export async function changeOfficialPaymentsAccount(input: z.input<typeof changeOfficialAccountSchema>) {
  return actionResult(() => changeOfficialPaymentsAccountImpl(input), "Не удалось сменить счёт выплат");
}
export async function reconcileTips(date: string, bankId: string, categoryId: string, reason = "") {
  return actionResult(() => reconcileTipsImpl(date, bankId, categoryId, reason), "Не удалось сверить чаевые");
}
export async function retryPayrollAdeskSync(paymentId: string) {
  return actionResult(() => retryPayrollAdeskSyncImpl(paymentId), "Не удалось повторить отправку в Adesk");
}
export async function cancelPayrollPayment(paymentId: string) {
  return actionResult(() => cancelPayrollPaymentImpl(paymentId), "Не удалось отменить выплату");
}
export async function confirmLegacyPayment(id: string, bankId: string, categoryId: string) {
  return actionResult(() => confirmLegacyPaymentImpl(id, bankId, categoryId), "Не удалось подтвердить выплату");
}
export async function loadPayrollRules() {
  return actionResult(() => loadPayrollRulesImpl(), "Не удалось загрузить правила оплаты");
}
export async function transferPayroll(input: Record<string, unknown>) {
  return actionResult(() => transferPayrollImpl(input), "Не удалось перенести начисление");
}
export async function cancelPayrollTransfer(id: string) {
  return actionResult(() => cancelPayrollTransferImpl(id), "Не удалось отменить перенос");
}
export async function loadPayrollTransactionDetails(id: string) {
  return actionResult(() => loadPayrollTransactionDetailsImpl(id), "Не удалось загрузить операцию");
}
export async function saveRoleCompensation(roleId: string, input: Record<string, unknown>, expectedRuleId: string | null) {
  return actionResult(() => saveRoleCompensationImpl(roleId, input, expectedRuleId), "Не удалось сохранить условия оплаты");
}
export async function assignPayrollPosition(employeeId: string, roleId: string, from: string) {
  return actionResult(() => assignPayrollPositionImpl(employeeId, roleId, from), "Не удалось назначить должность");
}
