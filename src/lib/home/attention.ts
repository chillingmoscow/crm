import "server-only";

import { loadAttendanceAttention } from "@/app/(dashboard)/people/payroll/actions";
import { formatRub } from "@/components/shared/money";
import { countInboxParts } from "@/lib/finance/recurring";
import { formatDayMonth, formatDayMonthTime } from "@/lib/format/date";
import { readBanksIfOwner } from "@/lib/integrations/banks/data";
import { getNomenclatureSyncState } from "@/lib/inventory/nomenclature-sync";
import { dayWindow } from "@/lib/sales/time";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { asLooseDb } from "@/lib/supabase/loose";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { attendanceSourceAtDate } from "@/lib/payroll/attendance";
import type { AttendanceRule, RoleMarkRule } from "@/lib/payroll/types";
import { checkInStaffPins, PIN_SHIFT_WINDOW_DAYS, peopleWithoutPin, type PinEmployee, type PinStaffRow } from "@/lib/people/pin";
import { pickShiftlessMarks, shiftlessMarksText, type ShiftlessMarkRow } from "./shiftless-marks";

import {
  ATTENTION_KINDS,
  attendanceTitle,
  bankStatementsText,
  candidatesTitle,
  capitalize,
  financeInboxDetail,
  financeInboxTitle,
  inventoryActsTitle,
  inventoryReviewDetail,
  medicalBooksDetail,
  medicalBooksTitle,
  type MedicalBooksSummary,
  namesPreview,
  payoutName,
  payrollCommentsDetail,
  payrollCommentsTitle,
  peopleDative,
  stationPinsTitle,
  stockActsOldestDetail,
  stockActsTitle,
  telegramChatsTitle,
  unassignedShiftsDetail,
  unassignedShiftsTitle,
  unassignedWriteoffsDetail,
  unassignedWriteoffsTitle,
  urgentFirst,
  type AttentionItem,
  type AttentionKind,
} from "./attention-text";
import { getHomeContext, type HomeContext } from "./context";
import { unassignedByMonth, type UnassignedDocRow, type UnassignedMarkRow } from "./unassigned-writeoffs";
import { ACT_SECTION, type ActKind } from "@/lib/stock/acts/form";
import { readPendingActs } from "@/lib/stock/acts/pending";
import { readDiscrepant } from "@/lib/telegram-chats/board";
import { addDaysIso, relativeDayLabel } from "./today";

export type { AttentionItem, AttentionKind } from "./attention-text";

/** Смены без сотрудника ищем на столько рабочих дней вперёд, включая сегодня. */
const UNASSIGNED_DAYS = 3;
/** Номенклатура синхронизируется раз в три часа; дольше семи — что-то сломалось. */
const SYNC_STALE_MS = 7 * 60 * 60 * 1000;
/** Неразнесённые списания ищем за столько месяцев, включая текущий. */
const UNASSIGNED_MONTHS = 3;

type Source = (ctx: HomeContext) => Promise<AttentionItem | null>;

/**
 * Кто видит пункт. Право — то же, что открывает экран, куда ведёт кнопка:
 * иначе пункт звал бы туда, где человеку нечего сделать.
 */
const ACCESS: Record<AttentionKind, (can: (code: string) => boolean) => boolean> = {
  quickresto_sync: (can) => can("inventory.sync_quickresto"),
  // Сверх этих прав экран открыт только владельцу: проверяет сам источник.
  bank_statements: (can) => can("settings.manage_integrations") && can("finance.view_bank_accounts"),
  finance_inbox: (can) => can("finance.view_transactions") && can("finance.create_transaction"),
  unassigned_shifts: (can) => can("schedule.view_all"),
  attendance: (can) => can("payroll.view"),
  // Те же, кто открывает «Сверку отметок»; решать там — с правом проверки выходов.
  shiftless_marks: (can) => can("payroll.view"),
  // Ответить может и смотрящий, но решить по штрафу — только тот, кто проверяет начисления.
  payroll_comments: (can) => can("payroll.view") && can("payroll.review"),
  candidates: (can) => can("people.manage_candidates"),
  // Те же права, что открывают «Документы → Инвентаризация».
  inventory_acts: (can) => can("inventory.view_documents") || can("inventory.fill_assigned_documents"),
  // Акты из Sheerly ждут того, кто проводит этот вид.
  stock_writeoffs: (can) => can("stock.post_acts"),
  stock_cooking: (can) => can("stock.post_cooking"),
  stock_processing: (can) => can("stock.post_processing"),
  stock_supplies: (can) => can("stock.post_supplies"),
  // Разносит тот, у кого есть право; журнал со списком — за `inventory.view_results`.
  writeoff_payers: (can) => can("inventory.assign_writeoff_pool") && can("inventory.view_results"),
  payout_plan: (can) => can("payroll.view"),
  // Состояние медкнижки база отдаёт с правом настройки зарплаты; кнопка — в список сотрудников.
  medical_books: (can) => can("payroll.configure") && can("people.view_staff"),
  // ПИН выдают в карточке сотрудника — с тем же правом, с каким его там видно.
  station_pins: (can) => can("people.edit_staff"),
  // То же право, что у страницы «Чаты».
  telegram_chats: (can) => can("people.edit_staff"),
};

type OpenCommentRow = { adjustment_id: string; employee_name: string; kind: string; business_date: string; body: string };

type MedicalRow = {
  name: string;
  roles: { requires_medical_book: boolean } | null;
  payroll_automation_people:
    | { medical_state: "missing" | "present"; valid_until: string | null }
    | { medical_state: "missing" | "present"; valid_until: string | null }[]
    | null;
};

const PENDING_KIND = {
  writeoff: "stock_writeoffs",
  cooking: "stock_cooking",
  processing: "stock_processing",
  supply: "stock_supplies",
} as const satisfies Record<ActKind, AttentionKind>;

async function pendingActsItem(ctx: HomeContext, kind: ActKind): Promise<AttentionItem | null> {
  const { count, oldestAt } = await readPendingActs(asLooseDb(await createClient()), ctx.venueId, kind);
  if (!count) return null;
  return {
    kind: PENDING_KIND[kind],
    count,
    urgent: false,
    title: stockActsTitle(count, kind),
    detail: stockActsOldestDetail(oldestAt, new Date(), ctx.timezone, kind),
    href: `${ACT_SECTION[kind].href}?view=pending`,
    action: "Провести",
  };
}

const SOURCES: Record<AttentionKind, Source> = {
  quickresto_sync: async (ctx) => {
    const state = await getNomenclatureSyncState(ctx.accountId);
    const now = new Date();
    if (state.result && !state.result.ok)
      return {
        kind: "quickresto_sync",
        count: 1,
        urgent: true,
        title: "Синхронизация с Quick Resto не прошла",
        detail: `Последняя попытка: ${formatDayMonthTime(state.result.finishedAt, now, ctx.timezone)}`,
        href: "/catalog/ingredients",
        action: "Открыть",
      };
    if (state.syncedAt && now.getTime() - Date.parse(state.syncedAt) > SYNC_STALE_MS)
      return {
        kind: "quickresto_sync",
        count: 1,
        urgent: false,
        title: "Номенклатура Quick Resto давно не обновлялась",
        detail: `Последнее обновление: ${formatDayMonthTime(state.syncedAt, now, ctx.timezone)}`,
        href: "/catalog/ingredients",
        action: "Открыть",
      };
    return null;
  },

  bank_statements: async () => {
    const alerts = ((await readBanksIfOwner()) ?? []).flatMap((c) => (c.health.alert ? [c.health.alert] : []));
    if (alerts.length === 0) return null;
    return {
      kind: "bank_statements",
      count: alerts.length,
      urgent: alerts.some((a) => a.urgent),
      ...bankStatementsText(alerts.map((a) => a.text)),
      href: "/settings/integrations/banks",
      action: "Открыть",
    };
  },

  finance_inbox: async () => {
    const parts = await countInboxParts();
    const count = parts.payments + parts.official + parts.payouts;
    if (count <= 0) return null;
    return {
      kind: "finance_inbox",
      count,
      urgent: parts.overdue + parts.official + parts.urgentPayouts > 0,
      title: financeInboxTitle(parts),
      detail: financeInboxDetail(parts),
      href: "/finance/inbox",
      action: "Разобрать",
    };
  },

  unassigned_shifts: async (ctx) => {
    const db = asLooseDb(await createClient());
    const until = dayWindow(addDaysIso(ctx.businessDay, UNASSIGNED_DAYS - 1), ctx.timezone, ctx.dayStartHour).end;
    const { data, error } = await db
      .from<{ starts_at: string }[]>("schedule_shifts")
      .select("starts_at")
      .eq("venue_id", ctx.venueId)
      .is("user_id", null)
      .is("payroll_employee_id", null)
      .gte("starts_at", new Date().toISOString())
      .lt("starts_at", new Date(until).toISOString());
    if (error) throw new Error(error.message);
    const count = data?.length ?? 0;
    if (!count) return null;
    const todayEnd = dayWindow(ctx.businessDay, ctx.timezone, ctx.dayStartHour).end;
    const today = (data ?? []).filter((s) => Date.parse(s.starts_at) < todayEnd).length;
    return {
      kind: "unassigned_shifts",
      count,
      urgent: today > 0,
      title: unassignedShiftsTitle(count),
      detail: unassignedShiftsDetail(today, count, UNASSIGNED_DAYS),
      href: "/schedule",
      action: "Назначить",
    };
  },

  attendance: async (ctx) => {
    const month = ctx.businessDay.slice(0, 7);
    // В начале месяца мог остаться хвост прошлого — смотрим и его.
    const previous = addDaysIso(`${month}-01`, -1).slice(0, 7);
    // Отметки станции без смены — отдельный пункт «Отметка без смены», здесь их не считаем.
    const result = await loadAttendanceAttention([previous, month], { home: true });
    if (!result.ok) throw new Error(result.error);
    const due = result.data.filter((m) => m.count > 0);
    const count = due.reduce((sum, m) => sum + m.count, 0);
    if (!count) return null;
    return {
      kind: "attendance",
      count,
      urgent: false,
      title: attendanceTitle(count),
      detail: "Нет отметки прихода или она расходится с графиком",
      href: `/schedule/attendance?month=${due[0].month}`,
      action: "Проверить",
    };
  },

  // Отметка прихода на рабочей станции без смены в графике: день не оплачивается, пока
  // управляющий не поставит смену или не исключит отметку. Строки табеля, а не сами отметки:
  // смену, поставленную позже, привязывает к отметке только пересчёт дня (shiftless-marks.ts).
  shiftless_marks: async (ctx) => {
    const db = asLooseDb(await createClient());
    const month = ctx.businessDay.slice(0, 7);
    // В начале месяца могли остаться отметки прошлого — смотрим и его (как «Сверка отметок»).
    const previous = addDaysIso(`${month}-01`, -1).slice(0, 7);
    const rows = await fetchAllRows<ShiftlessMarkRow>(() =>
      db
        .from<ShiftlessMarkRow[]>("payroll_attendance")
        .select("business_date,starts_at,employee_id,shift_id,status,source,reviewed_by")
        .eq("venue_id", ctx.venueId)
        .eq("source", "workstation")
        .eq("status", "unplanned")
        .is("shift_id", null)
        .is("reviewed_by", null)
        .gte("business_date", `${previous}-01`)
        .lte("business_date", ctx.businessDay),
    );
    if (!rows.length) return null;
    const ids = [...new Set(rows.flatMap((r) => (r.employee_id ? [r.employee_id] : [])))];
    const people = ids.length
      ? await db.from<{ id: string; name: string }[]>("payroll_employees").select("id,name").in("id", ids)
      : { data: [], error: null };
    if (people.error) throw new Error(people.error.message);
    const marks = pickShiftlessMarks(rows, new Map((people.data ?? []).map((p) => [p.id, p.name])), {
      businessDay: ctx.businessDay,
    });
    const text = shiftlessMarksText(marks, ctx.businessDay, ctx.timezone);
    if (!text) return null;
    const days = [...new Set(marks.map((m) => m.date))];
    return {
      kind: "shiftless_marks",
      count: marks.length,
      urgent: false,
      title: text.title,
      detail: text.detail,
      href: days.length === 1 ? `/schedule/attendance?date=${days[0]}` : `/schedule/attendance?month=${marks[0].date.slice(0, 7)}`,
      action: "Проверить",
    };
  },

  // Комментарии сотрудников к своим штрафам и другим записям, на которые никто не ответил.
  // Правило «ждёт ответа» — в базе (`private.payroll_open_comments`), то же у журнала и карточки.
  payroll_comments: async () => {
    const db = asLooseDb(await createClient());
    const { data, error } = await db.rpc("payroll_open_comments", {});
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as OpenCommentRow[];
    if (!rows.length) return null;
    const comments = rows.map((r) => ({ name: r.employee_name, kind: r.kind, body: r.body }));
    // Первым — самый давний: один открывается карточкой, несколько — списком его месяца.
    const month = rows[0].business_date.slice(0, 7);
    return {
      kind: "payroll_comments",
      count: rows.length,
      urgent: false,
      title: payrollCommentsTitle(comments),
      detail: payrollCommentsDetail(comments),
      href:
        rows.length === 1
          ? `/people/payroll?entry=${rows[0].adjustment_id}&month=${month}&view=comments`
          : `/people/payroll?month=${month}&tab=journal&comments=open`,
      action: "Ответить",
    };
  },

  candidates: async () => {
    const db = asLooseDb(await createClient());
    const { data, error } = await db.rpc("candidate_new_count", {});
    if (error) throw new Error(error.message);
    const count = typeof data === "number" ? data : 0;
    if (count <= 0) return null;
    return {
      kind: "candidates",
      count,
      urgent: false,
      title: candidatesTitle(count),
      detail: "Ждут первого просмотра",
      href: "/people/candidates",
      action: "Посмотреть",
    };
  },

  inventory_acts: async (ctx) => {
    const db = asLooseDb(await createClient());
    // Только числа: непроведённых актов может быть больше, чем отдаёт выборка.
    const open = () =>
      db
        .from("documents")
        .select("id", { count: "exact", head: true })
        .eq("document_kind", "inventory")
        .eq("venue_id", ctx.venueId)
        .is("archived_at", null);
    const [all, review] = await Promise.all([
      open().neq("status", "processed"),
      open().eq("status", "ready_for_review"),
    ]);
    if (all.error) throw new Error(all.error.message);
    if (review.error) throw new Error(review.error.message);
    const count = all.count ?? 0;
    if (!count) return null;
    const ready = review.count ?? 0;
    return {
      kind: "inventory_acts",
      count,
      urgent: false,
      title: inventoryActsTitle(count),
      detail: inventoryReviewDetail(ready, count),
      href: "/documents/inventory",
      action: "Открыть",
    };
  },

  // Оформленные сотрудниками в Sheerly и ждущие проведения (и застрявшие в отправке в Quick
  // Resto): списания и приготовления — разные документы, у каждого свой пункт.
  stock_writeoffs: (ctx) => pendingActsItem(ctx, "writeoff"),
  stock_cooking: (ctx) => pendingActsItem(ctx, "cooking"),
  // Переработка проводится сама; сюда попадает отменённая или та, что не прошла.
  stock_processing: (ctx) => pendingActsItem(ctx, "processing"),
  stock_supplies: (ctx) => pendingActsItem(ctx, "supply"),

  // Проведённые списания Quick Resto, у которых не выбрано, кто платит: пока такие есть,
  // удержание за месяц не посчитать. Правило — то же, что у журнала (`writeoffPoolState`).
  writeoff_payers: async (ctx) => {
    const db = asLooseDb(await createClient());
    const month = ctx.businessDay.slice(0, 7);
    let from = `${month}-01`;
    for (let i = 1; i < UNASSIGNED_MONTHS; i++) from = `${addDaysIso(from, -1).slice(0, 7)}-01`;
    const [docs, marks, targets] = await Promise.all([
      fetchAllRows<UnassignedDocRow>(() =>
        db
          .from<UnassignedDocRow[]>("stock_writeoff_documents")
          .select("venue_id,external_id,missing_at,business_date,processed:payload->processed,kind:payload->kind,lines:payload->lines")
          .eq("account_id", ctx.accountId)
          .eq("venue_id", ctx.venueId)
          .gte("business_date", from),
      ),
      fetchAllRows<UnassignedMarkRow>(() =>
        db
          .from<UnassignedMarkRow[]>("writeoff_pool_assignments")
          .select("venue_id,external_id,pool,department_id,employee_id")
          .eq("account_id", ctx.accountId)
          .eq("venue_id", ctx.venueId),
      ),
      db.rpc("writeoff_pool_targets"),
    ]);
    if (targets.error) throw new Error(targets.error.message);
    const departments = (targets.data as { departments?: { id: string; archived: boolean }[] } | null)?.departments ?? [];
    const months = unassignedByMonth(docs, marks, {
      activeDepartments: new Set(departments.filter((d) => !d.archived).map((d) => d.id)),
    });
    if (!months.length) return null;
    const count = months.reduce((sum, m) => sum + m.count, 0);
    return {
      kind: "writeoff_payers",
      count,
      urgent: false,
      title: unassignedWriteoffsTitle(count),
      detail: unassignedWriteoffsDetail(months),
      href: `/documents/writeoffs?month=${months[0].month}&pool=unassigned`,
      action: "Выбрать",
    };
  },

  // Медкнижка нужна по должности; штраф за непредоставленную и просроченную
  // большой, поэтому они в очереди, пока их не исправят в карточке.
  medical_books: async (ctx) => {
    const db = asLooseDb(await createClient());
    const rows = await fetchAllRows<MedicalRow>(() =>
      db
        .from<MedicalRow[]>("payroll_employees")
        .select("name, roles(requires_medical_book), payroll_automation_people(medical_state, valid_until)")
        .eq("account_id", ctx.accountId)
        .eq("venue_id", ctx.venueId)
        .eq("active", true),
    );
    const soonUntil = addDaysIso(ctx.calendarDay, 30);
    const summary: MedicalBooksSummary = { missing: [], expired: [], soon: [] };
    for (const row of rows) {
      if (!row.roles?.requires_medical_book) continue;
      const person = Array.isArray(row.payroll_automation_people)
        ? row.payroll_automation_people[0]
        : row.payroll_automation_people;
      if ((person?.medical_state ?? "missing") === "missing") summary.missing.push(row.name);
      else if (person?.valid_until && person.valid_until < ctx.calendarDay) summary.expired.push(row.name);
      else if (person?.valid_until && person.valid_until <= soonUntil) summary.soon.push(row.name);
    }
    for (const list of Object.values(summary)) list.sort((a, b) => a.localeCompare(b, "ru"));
    const count = summary.missing.length + summary.expired.length + summary.soon.length;
    if (!count) return null;
    return {
      kind: "medical_books",
      count,
      urgent: summary.missing.length > 0 || summary.expired.length > 0,
      title: medicalBooksTitle(summary),
      detail: medicalBooksDetail(summary),
      href: "/people/staff",
      action: "Открыть",
    };
  },

  // ПИН нужен каждому, кто отмечает приход (на станции или в кассе): действующие сотрудники
  // зарплаты, кроме тех, кто «не участвует» в учёте, считается по графику или в должности,
  // которая не выходит на смены (`schedule_hidden_roles`) и смен ±14 дней не имеет. ПИН не из 4
  // цифр — то же, что нет ПИНа. Читает сервер: в пункт попадают только имена, без ПИНов.
  station_pins: async (ctx) => {
    const db = asLooseDb(createAdminClient());
    const shiftsFrom = new Date(dayWindow(addDaysIso(ctx.businessDay, -PIN_SHIFT_WINDOW_DAYS), ctx.timezone, ctx.dayStartHour).start).toISOString();
    const shiftsTo = new Date(dayWindow(addDaysIso(ctx.businessDay, PIN_SHIFT_WINDOW_DAYS), ctx.timezone, ctx.dayStartHour).end).toISOString();
    const [employees, staff, rules, settings, hidden, shifts, roleMarks] = await Promise.all([
      fetchAllRows<PinEmployee>(() =>
        db
          .from<PinEmployee[]>("payroll_employees")
          .select("id,name,casual,local_user_id,quickresto_pin")
          .eq("account_id", ctx.accountId)
          .eq("venue_id", ctx.venueId)
          .eq("active", true),
      ),
      fetchAllRows<PinStaffRow>(() =>
        db
          .from<PinStaffRow[]>("user_venue_roles")
          .select("user_id,terminal_pin,role_id")
          .eq("venue_id", ctx.venueId)
          .eq("status", "active")
          .is("fired_at", null),
      ),
      fetchAllRows<AttendanceRule>(() =>
        db
          .from<AttendanceRule[]>("payroll_attendance_rules")
          .select("id,employee_id,source,valid_from,reason,created_by,created_at")
          .eq("venue_id", ctx.venueId),
      ),
      db
        .from<{ station_marks_from: string | null; role_marks_from: string | null }>("payroll_settings")
        .select("station_marks_from,role_marks_from")
        .eq("venue_id", ctx.venueId)
        .maybeSingle(),
      // Должности, которые не выходят на смены («Выходит на смены» выключен в карточке должности).
      db.from<{ role_id: string }[]>("schedule_hidden_roles").select("role_id").eq("venue_id", ctx.venueId),
      // Кому всё же ставят смены (±14 дней) — ПИН нужен и в такой должности.
      fetchAllRows<{ user_id: string }>(() =>
        db
          .from<{ user_id: string }[]>("schedule_shifts")
          .select("user_id")
          .eq("venue_id", ctx.venueId)
          .eq("published", true)
          .not("user_id", "is", null)
          .gte("starts_at", shiftsFrom)
          .lt("starts_at", shiftsTo),
      ),
      // Должности, которые не отмечают приход: их сотрудники по умолчанию «по графику», ПИН не нужен.
      db.rpc("payroll_role_mark_rules", { p_venue: ctx.venueId }) as unknown as Promise<{
        data: RoleMarkRule[] | null;
        error: { message: string } | null;
      }>,
    ]);
    if (roleMarks.error) throw new Error(roleMarks.error.message);
    if (settings.error) throw new Error(settings.error.message);
    if (hidden.error) throw new Error(hidden.error.message);
    const staffPins = checkInStaffPins(
      staff,
      new Set((hidden.data ?? []).map((r) => r.role_id)),
      new Set(shifts.map((r) => r.user_id)),
    );
    // ПИН подменного меняют на его странице в «Зарплате» — без доступа к ней подменных не
    // показываем: пункт звал бы туда, где их не исправить.
    const canEditCasualPins = ctx.permissions.has("payroll.view");
    const names = peopleWithoutPin({
      employees: canEditCasualPins ? employees : employees.filter((e) => !e.casual),
      staffPins,
      marks: (id) => {
        const source = attendanceSourceAtDate(rules, id, ctx.businessDay, settings.data?.station_marks_from, {
          rules: roleMarks.data ?? [],
          from: settings.data?.role_marks_from,
        });
        return source !== "excluded" && source !== "schedule";
      },
    });
    if (!names.length) return null;
    return {
      kind: "station_pins",
      count: names.length,
      urgent: false,
      title: stationPinsTitle(names.length),
      detail: namesPreview(names),
      href: "/people/staff",
      action: "Выдать",
    };
  },

  // По последним отметкам фоновой проверки, без запросов в Telegram: те же люди, что
  // страница «Чаты» показывает по умолчанию. Бот или чаты не настроены — пункта нет.
  telegram_chats: async (ctx) => {
    const people = await readDiscrepant(asLooseDb(createAdminClient()), ctx.accountId, ctx.venueId);
    const names = people.map((p) => p.name);
    if (!names.length) return null;
    return {
      kind: "telegram_chats",
      count: names.length,
      urgent: false,
      title: telegramChatsTitle(names.length),
      detail: namesPreview(names),
      href: "/people/staff/chats",
      action: "Открыть",
    };
  },

  payout_plan: async (ctx) => {
    const db = asLooseDb(await createClient());
    const plans = await db
      .from<{ id: string; month: string; payout_no: number; state: string }[]>("payroll_payout_plans")
      .select("id,month,payout_no,state")
      .eq("venue_id", ctx.venueId)
      .eq("schedule", "main")
      .neq("state", "cancelled")
      .order("month", { ascending: false })
      .order("payout_no", { ascending: false })
      .limit(1);
    if (plans.error) throw new Error(plans.error.message);
    const plan = plans.data?.[0];
    if (!plan) return null;
    const rows = await db
      .from<{ pay_date: string | null; amount: number; issued: number }[]>("payroll_payout_rows")
      .select("pay_date,amount,issued")
      .eq("venue_id", ctx.venueId)
      .eq("plan_id", plan.id);
    if (rows.error) throw new Error(rows.error.message);
    const due = (rows.data ?? [])
      .map((r) => ({ date: r.pay_date, left: Number(r.amount) - Number(r.issued) }))
      .filter((r) => r.left > 0.004);
    if (!due.length) return null;
    const name = payoutName(plan.month, plan.payout_no);
    if (plan.state === "draft") {
      const total = due.reduce((sum, r) => sum + r.left, 0);
      return {
        kind: "payout_plan",
        count: 1,
        urgent: false,
        title: "План выплат ждёт утверждения",
        detail: `${capitalize(name)}: ${formatRub(total)}, ${peopleDative(due.length)}`,
        href: "/people/payroll?tab=plan",
        action: "Проверить",
      };
    }
    // Утверждённый план: ближайший день выплаты, на который ещё есть что выдать.
    const next = due
      .map((r) => r.date)
      .filter((d): d is string => !!d)
      .sort()[0];
    const day = next ? due.filter((r) => r.date === next) : due;
    const total = day.reduce((sum, r) => sum + r.left, 0);
    const overdue = !!next && next < ctx.businessDay;
    const when = next ? (relativeDayLabel(next, ctx.businessDay)?.toLowerCase() ?? formatDayMonth(next)) : null;
    return {
      kind: "payout_plan",
      count: 1,
      urgent: overdue,
      title: overdue
        ? `Выплата просрочена с ${formatDayMonth(next)}`
        : when
          ? `Ближайшая выплата: ${when}`
          : "Ближайшая выплата",
      detail: `${capitalize(name)}: ${formatRub(total)}, ${peopleDative(day.length)}`,
      href: "/people/payroll?tab=plan",
      action: "Открыть план",
    };
  },
};

/**
 * Очередь «Требует внимания» на главной: каждый пункт — дело с кнопкой, куда
 * идти. Пункты, на которые у человека нет прав, не считаются вовсе. Источники
 * читаются параллельно; сбой одного не роняет очередь — он попадает в
 * `failed`, а остальные пункты показываются.
 */
export async function getAttentionItems(): Promise<{
  items: AttentionItem[];
  failed: AttentionKind[];
}> {
  const ctx = await getHomeContext();
  if (!ctx) return { items: [], failed: [] };
  const can = (code: string) => ctx.permissions.has(code);
  const kinds = ATTENTION_KINDS.filter((kind) => ACCESS[kind](can));
  const results = await Promise.allSettled(kinds.map((kind) => SOURCES[kind](ctx)));
  const items: AttentionItem[] = [];
  const failed: AttentionKind[] = [];
  results.forEach((result, i) => {
    if (result.status === "fulfilled") {
      if (result.value) items.push(result.value);
    } else {
      console.error(`[home-attention] ${kinds[i]}:`, result.reason);
      failed.push(kinds[i]);
    }
  });
  return { items: urgentFirst(items), failed };
}

/** Есть ли у человека хоть один источник очереди — показывать ли блок вообще. */
export function canSeeAttention(permissions: Set<string>): boolean {
  const can = (code: string) => permissions.has(code);
  return ATTENTION_KINDS.some((kind) => ACCESS[kind](can));
}
