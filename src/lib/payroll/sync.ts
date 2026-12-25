import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import {
  effectiveMetrics,
  salesSettingsColumns,
  type SalesDay,
  type SalesSettings,
} from "@/lib/sales/types";
import { businessDate, addDays } from "@/lib/sales/time";
import type { Shift } from "@/lib/schedule/types";
import type {
  PayEmployee,
  PayModel,
  PayRule,
  PaySettings,
  Attendance,
  Adjustment,
  Accrual,
  Cashbox,
  PayAssignment,
} from "./types";
import { readPayrollDay, legacyExtras } from "./source";
import { departmentShares, extrasEligible, readyUpsellBonus, staleUpsellPayrollDays } from "./upsell-share";
import { applyScheduleReviews, reconcileAttendance, reconcileBoundaryClocks, blocksPayrollAttendance, attendanceSourceAtDate, payrollFactRows, stationAttendance } from "./attendance";
import {
  computeAccrual,
  hasShiftPay,
  mergeMonthlyAccrual,
  selectRule,
  effectivePayModel,
  employeeAtDate,
  shiftPayModelId,
  shiftDutyRoleName,
  shiftDutyDepartment,
  recognizeTipComment,
  tipMatch,
  tipBatch,
} from "./calculate";
import { excludedBasis, payrollMetrics, type SalesExclusion } from "./sales-exclusions";
import { previewPayrollBonuses } from "./bonus-preview";
import { enqueueDay } from "@/lib/sales/sync";
const db = () => asLooseDb(createAdminClient());
export async function queuePayroll(
  accountId: string,
  venueId: string,
  dates: string[],
) {
  const admin = db();
  const { data: settings } = await admin
    .from<PaySettings>("payroll_settings")
    .select("*")
    .eq("account_id", accountId)
    .eq("venue_id", venueId)
    .single();
  if (!settings || !settings.enabled)
    throw new Error("Включите обработку зарплаты в настройках заведения");
  for (const date of dates) {
    if (date < settings.starts_on || (settings.historical_through && date <= settings.historical_through)) continue;
    const old = await admin
      .from<{ state: string }>("payroll_source_days")
      .select("state")
      .eq("venue_id", venueId)
      .eq("business_date", date)
      .maybeSingle();
    if (old.data?.state === "loading") continue;
    const { error } = await admin.from("payroll_source_days").upsert(
      {
        account_id: accountId,
        venue_id: venueId,
        business_date: date,
        state: "pending",
        error: null,
      },
      { onConflict: "venue_id,business_date" },
    );
    if (error) throw new Error(error.message);
  }
}
export async function processPayrollDay() {
  const admin = db(),
    claimed = await admin.rpc("payroll_claim_day");
  if (claimed.error) throw new Error(claimed.error.message);
  const job = claimed.data as {
    account_id: string;
    venue_id: string;
    date: string;
    lease_token: string;
  } | null;
  if (!job) return { idle: true };
  const { account_id: accountId, venue_id: venueId, date, lease_token } = job;
  try {
    const results = await Promise.all([
      admin
        .from<PaySettings>("payroll_settings")
        .select("*")
        .eq("venue_id", venueId)
        .single(),
      admin
        .from<SalesSettings>("sales_settings")
        .select(salesSettingsColumns)
        .eq("venue_id", venueId)
        .single(),
      admin
        .from<PayEmployee[]>("payroll_employees")
        .select("*")
        .eq("venue_id", venueId),
      admin
        .from<PayModel[]>("payroll_models")
        .select("*")
        .eq("venue_id", venueId),
      admin
        .from<PayRule[]>("payroll_rule_versions")
        .select("*")
        .eq("venue_id", venueId),
      admin
        .from<Attendance[]>("payroll_attendance")
        .select("*")
        .eq("venue_id", venueId)
        .eq("business_date", date),
      admin
        .from<Adjustment[]>("payroll_adjustments")
        .select("*")
        .eq("venue_id", venueId)
        .eq("business_date", date),
      admin
        .from<SalesDay>("sales_days")
        .select("*")
        .eq("venue_id", venueId)
        .eq("business_date", date)
        .maybeSingle(),
    ]);
    for (const r of results) if (r.error) throw new Error(r.error.message);
    const [
      settingsResult,
      salesResult,
      employeesResult,
      modelsResult,
      rulesResult,
      priorResult,
      adjustmentsResult,
      dayResult,
    ] = results;
    const settings = settingsResult.data!,
      sales = salesResult.data!,
      employees = employeesResult.data ?? [],
      models = modelsResult.data ?? [],
      rules = rulesResult.data ?? [],
      prior = priorResult.data ?? [],
      adjustments = (adjustmentsResult.data ?? []).filter(
        (a) => !a.deleted_at && (!a.medium || a.medium === "money"),
      ),
      day = dayResult.data;
    const reviewsResult = await admin
      .from<import("./types").ScheduleReview[]>("payroll_schedule_reviews")
      .select("*")
      .eq("account_id", accountId)
      .eq("venue_id", venueId)
      .eq("business_date", date);
    if (reviewsResult.error) throw new Error(reviewsResult.error.message);
    // Позиции чеков, которые не учитываются в оплате труда: оборот смены
    // остаётся прежним, уменьшается только база процента.
    const exclusionsResult = await admin
      .from<Pick<SalesExclusion, "amount" | "part">[]>("payroll_sales_exclusions")
      .select("amount,part")
      .eq("account_id", accountId)
      .eq("venue_id", venueId)
      .eq("business_date", date)
      .is("restored_at", null);
    if (exclusionsResult.error) throw new Error(exclusionsResult.error.message);
    const excluded = excludedBasis(exclusionsResult.data ?? []);
    const scheduleReviews = reviewsResult.data ?? [];
    const assignmentsResult = await admin
      .from<PayAssignment[]>("payroll_employee_models")
      .select("*")
      .eq("venue_id", venueId);
    if (assignmentsResult.error)
      throw new Error(assignmentsResult.error.message);
    for (let i = 0; i < employees.length; i++)
      employees[i] = employeeAtDate(
        employees[i],
        assignmentsResult.data ?? [],
        models,
        date,
      );
    const roleRows = await admin.from<{ id: string; name: string; department_id: string | null }[]>("roles")
      .select("id,name,department_id").eq("venue_id", venueId);
    if (roleRows.error) throw new Error(roleRows.error.message);
    const rolesById = new Map((roleRows.data ?? []).map((role) => [role.id, role]));
    const departmentsByRole = new Map((roleRows.data ?? []).map((role) => [role.id, role.department_id]));
    // Допродажи по подразделениям: с даты перехода подразделения (первая версия
    // его правил) прибавка берётся из готового дня по чекам, а не из отчётов
    // Quick Resto по названию должности. Дни до перехода — прежний расчёт.
    const [upsellDepartments, upsellRules, upsellDays, departmentRows] = await Promise.all([
      admin.from<{ department_id: string; legacy_kind: "bar" | "masters" | null }[]>("sales_upsell_departments")
        .select("department_id,legacy_kind").eq("account_id", accountId).eq("venue_id", venueId),
      admin.from<{ department_id: string; valid_from: string }[]>("sales_upsell_rules")
        .select("department_id,valid_from").eq("account_id", accountId).eq("venue_id", venueId),
      admin.from<{ department_id: string; state: string; result: unknown; computed_at: string | null; provisional: boolean }[]>("sales_upsell_days")
        .select("department_id,state,result,computed_at,provisional").eq("account_id", accountId).eq("venue_id", venueId).eq("business_date", date),
      admin.from<{ id: string; name: string }[]>("departments").select("id,name").eq("venue_id", venueId),
    ]);
    for (const r of [upsellDepartments, upsellRules, upsellDays, departmentRows])
      if (r.error) throw new Error(r.error.message);
    const switchDates = new Map<string, string>();
    for (const r of upsellRules.data ?? []) {
      const known = switchDates.get(r.department_id);
      if (!known || r.valid_from < known) switchDates.set(r.department_id, r.valid_from);
    }
    const switchedOn = (departmentId: string) => {
      const from = switchDates.get(departmentId);
      return from !== undefined && from <= date;
    };
    const switchedDepartments = [...switchDates.keys()].filter(switchedOn);
    const legacySwitched = {
      bar: (upsellDepartments.data ?? []).some((d) => d.legacy_kind === "bar" && switchedOn(d.department_id)),
      masters: (upsellDepartments.data ?? []).some((d) => d.legacy_kind === "masters" && switchedOn(d.department_id)),
    };
    const upsellRow = (departmentId: string) =>
      (upsellDays.data ?? []).find((d) => d.department_id === departmentId);
    // Какие дни подразделений учтены в этом расчёте: после фиксации сверяемся,
    // не досчитался ли день, пока шёл расчёт зарплаты.
    const upsellUsed = Object.fromEntries(
      switchedDepartments.map((id) => {
        const row = upsellRow(id);
        return [id, row?.state === "ready" && !row.provisional ? row.computed_at : null];
      }),
    );
    const upsellAmounts = new Map(switchedDepartments.map((id) => [id, readyUpsellBonus(upsellRow(id))]));
    const departmentName = (id: string) =>
      (departmentRows.data ?? []).find((d) => d.id === id)?.name ?? "Подразделение";
    const positionName = (modelId: string | null) => {
      const roleId = models.find((model) => model.id === modelId)?.role_id;
      return roleId ? rolesById.get(roleId)?.name : undefined;
    };
    const attendanceRules=await admin.from<import("./types").AttendanceRule[]>("payroll_attendance_rules").select("*").eq("account_id",accountId).eq("venue_id",venueId);
    if(attendanceRules.error) throw new Error(attendanceRules.error.message);
    // Должности, которые не отмечают приход (миграция 492): их штатные сотрудники по умолчанию «по графику».
    const roleMarkRules=await (admin.rpc("payroll_role_mark_rules",{p_venue:venueId}) as unknown as Promise<{data:import("./types").RoleMarkRule[]|null;error:{message:string}|null}>);
    if(roleMarkRules.error) throw new Error(roleMarkRules.error.message);
    for(const employee of employees) employee.attendance_source=attendanceSourceAtDate(attendanceRules.data??[],employee.id,date,settings.station_marks_from,{rules:roleMarkRules.data??[],from:settings.role_marks_from});
    // Отметки прихода на рабочей станции за день (миграция 469). Пишутся мимо
    // загрузки дня, поэтому читаются здесь и уходят в табель вместе с ней.
    const stationMarks=await admin.from<import("./types").StationMark[]>("payroll_station_marks")
      .select("fact_id,employee_id,business_date,shift_id,marked_at")
      .eq("account_id",accountId).eq("venue_id",venueId).eq("business_date",date);
    if(stationMarks.error) throw new Error(stationMarks.error.message);
    const source = await readPayrollDay(
      settings,
      date,
      sales.timezone,
      sales.day_start_hour,
      legacySwitched,
    );
    const linksResult = await admin
      .from<{ external_id: string; local_id: string }[]>(
        "external_entity_links",
      )
      .select("external_id,local_id")
      .eq("account_id", accountId)
      .eq("provider", "quickresto")
      .eq("entity_type", "staff");
    const membersResult = await admin
      .from<{ user_id: string }[]>("user_venue_roles")
      .select("user_id")
      .eq("venue_id", venueId)
      .eq("status", "active")
      .is("fired_at", null);
    if (linksResult.error || membersResult.error)
      throw new Error("Не удалось сопоставить сотрудников с графиком");
    for (const item of source.attendance) {
      const qrId = Number((item.owner as { id: number })?.id);
      if (!Number.isSafeInteger(qrId)) continue;
      let employee = employees.find((e) => Number(e.quickresto_id) === qrId);
      const userId = linksResult.data?.find(
          (l) => Number(l.external_id) === qrId,
        )?.local_id,
        linked =
          userId && membersResult.data?.some((m) => m.user_id === userId)
            ? userId
            : null;
      if (!employee) {
        const created = await admin
          .from<PayEmployee>("payroll_employees")
          .insert({
            account_id: accountId,
            venue_id: venueId,
            quickresto_id: qrId,
            name: String(
              (item.owner as { title?: string })?.title ??
                `Сотрудник Quick Resto №${qrId}`,
            ),
            local_user_id: linked,
            role_name: "Не назначена",
          })
          .select("*")
          .single();
        if (created.error || !created.data)
          throw new Error("Не удалось добавить нового участника смены");
        employee = created.data;
        // Источник прихода — как у остальных (выше): после перехода заведения на
        // рабочую станцию отметки Quick Resto нового участника не берутся и не
        // повисают в «Сверке отметок» несвязанными выходами.
        employee.attendance_source = attendanceSourceAtDate(
          attendanceRules.data ?? [], employee.id, date, settings.station_marks_from, { rules: roleMarkRules.data ?? [], from: settings.role_marks_from });
        employees.push(employee);
      } else if (!employee.local_user_id && linked) {
        const updated = await admin
          .from("payroll_employees")
          .update({ local_user_id: linked })
          .eq("id", employee.id)
          .eq("venue_id", venueId);
        if (updated.error) throw new Error("Не удалось связать график и факт");
        employee.local_user_id = linked;
      }
    }
    // Отметки Quick Resto не берём у тех, чей приход считается по графику или
    // по рабочей станции.
    const rows = payrollFactRows(source.attendance.filter(r=>!employees.some(e=>(e.attendance_source==="schedule"||e.attendance_source==="workstation")&&e.quickresto_id!==null&&e.quickresto_id===Number((r.owner as {id:number})?.id))).map((r) => ({
      id: Number(r.id),
      owner: { id: Number((r.owner as { id: number })?.id) },
      startTime: Number(r.startTime),
      endTime: r.endTime ? Number(r.endTime) : null,
    })),employees);
    if (
      rows.some(
        (r) =>
          !Number.isSafeInteger(r.id) ||
          !Number.isFinite(r.startTime) ||
          !Number.isSafeInteger(r.owner.id) ||
          (r.endTime !== null && !Number.isFinite(r.endTime)),
      )
    )
      throw new Error("Некорректные отметки Quick Resto");
    const own = rows.filter(
      (r) =>
        businessDate(
          new Date(r.startTime),
          sales.timezone,
          sales.day_start_hour,
        ) === date,
    );
    // A mark can overlap a night shift on either side of the business day.
    const lastEnd = own.reduce(
      (end, row) => Math.max(end, row.endTime ?? row.startTime + 86400000),
      source.window.end,
    );
    const shiftResult = await admin.from<Shift[]>("schedule_shifts").select("*")
      .eq("venue_id", venueId).eq("published", true)
      .gte("ends_at", new Date(source.window.start).toISOString())
      .lt("starts_at", new Date(lastEnd).toISOString());
    if (shiftResult.error) throw new Error(shiftResult.error.message);
    const shifts = shiftResult.data ?? [];
    if (shifts.length >= 1000) throw new Error("Неполный список смен рабочего дня");
    const crossBoundary = rows.filter((r) => !own.includes(r));
    const dayShiftIds = shifts.filter((shift) =>
      businessDate(new Date(shift.starts_at), sales.timezone, sales.day_start_hour) === date,
    ).map((shift) => shift.id);
    const [checkedBoundary, previousFacts] = await Promise.all([
      crossBoundary.length ? admin
          .from<Attendance[]>("payroll_attendance")
          .select("*")
          .eq("account_id", accountId)
          .eq("venue_id", venueId)
          .in(
            "external_id",
            crossBoundary.map((r) => r.id),
          )
      : { data: [] as Attendance[], error: null },
      dayShiftIds.length ? admin.from<Attendance[]>("payroll_attendance")
        .select("*")
        .eq("account_id", accountId)
        .eq("venue_id", venueId)
        .eq("status", "confirmed")
        .gte("external_id", 1)
        .lt("business_date", date)
        .in("shift_id", dayShiftIds)
      : { data: [] as Attendance[], error: null },
    ]);
    if (checkedBoundary.error) throw new Error(checkedBoundary.error.message);
    if (previousFacts.error) throw new Error(previousFacts.error.message);
    const boundary = reconcileBoundaryClocks(
      crossBoundary, checkedBoundary.data ?? [], employees,
    );
    const unresolvedBoundary = boundary.unresolved;
    const stationRows = stationAttendance(
      stationMarks.data ?? [],
      shifts,
      employees,
      date,
      sales.timezone,
      sales.day_start_hour,
      settings.station_marks_from ?? null,
    );
    const reconciled = reconcileAttendance(
      own,
      employees,
      shifts,
      date,
      sales.timezone,
      sales.day_start_hour,
      stationRows,
    );
    const { items: attendance, missing: unresolvedMissing, marks } = applyScheduleReviews(
      reconciled,
      shifts,
      scheduleReviews,
      date,
      day?.status === "complete" ? settings.schedule_fallback_from ?? null : null,
      { prior, boundaryClocks: boundary.countable, confirmedOnAnotherDay: previousFacts.data ?? [], employees },
    );
    const primaryEmployees = employees.map(e => ({...e}));
    const positionIssues = new Map<string, string>();
    // Подразделение должности, в которой сотрудник работал: по смене графика,
    // без смены — по должности его схемы оплаты на этот день.
    const dutyDepartments = new Map<string, string | null>();
    const sameDepartmentRateFrom = settings.same_department_rate_from
      ? Date.parse(settings.same_department_rate_from)
      : Infinity;
    // Select the shift pay model independently of the primary monthly salary.
    for (let i = 0; i < employees.length; i++) {
      const planned = shifts.filter(
        (s) =>
          (s.payroll_employee_id === employees[i].id || Boolean(employees[i].local_user_id && s.user_id === employees[i].local_user_id)) &&
          marks[s.id]?.state !== "excluded" &&
          s.published &&
          Date.parse(s.ends_at) <= Date.now() &&
          businessDate(
            new Date(s.starts_at),
            sales.timezone,
            sales.day_start_hour,
          ) === date,
      );
      const person = employees[i];
      const paysShift = (modelId: string) => hasShiftPay(
        models.find((m) => m.id === modelId) ?? null,
        selectRule(rules, { ...person, model_id: modelId }, date),
      );
      const choices = planned.map((shift) => {
        const modelId = shiftPayModelId(
          shift,
          person,
          models,
          departmentsByRole,
          Date.parse(shift.starts_at) >= sameDepartmentRateFrom,
          paysShift,
        );
        const positionName = shift.role_id ? rolesById.get(shift.role_id)?.name : null;
        return {
          modelId,
          duty: shiftDutyRoleName(shift, models, modelId, positionName, person.role_name),
          department: shiftDutyDepartment(shift, models, modelId, departmentsByRole),
        };
      });
      const ids = [...new Set(choices.map((choice) => choice.modelId))];
      const duties = [...new Set(choices.map((choice) => choice.duty))];
      if (ids.length > 1 || duties.length > 1) positionIssues.set(person.id,"За рабочий день указаны разные должности. Уточните должность смены");
      if (planned.length && ids.includes(null)) positionIssues.set(person.id,"Для должности смены не настроена оплата");
      if (ids.length) {
        const modelId = ids.length === 1 ? (ids[0] ?? null) : null;
        const selectedModel = models.find((m) => m.id === modelId);
        employees[i] = {
          ...person,
          model_id: modelId,
          role_name: duties.length === 1 ? duties[0] : selectedModel?.role_name ?? person.role_name,
        };
        const departments = [...new Set(choices.map((choice) => choice.department))];
        if (departments.length === 1) dutyDepartments.set(person.id, departments[0]);
      }
      if (!dutyDepartments.has(employees[i].id)) {
        const roleId = models.find((m) => m.id === employees[i].model_id)?.role_id;
        dutyDepartments.set(employees[i].id, roleId ? departmentsByRole.get(roleId) ?? null : null);
      }
    }
    const present = [
      ...new Set(
        attendance
          .filter((r) => r.status !== "ignored" && r.employee_id)
          .map((r) => r.employee_id!),
      ),
    ].map((id) => employees.find((e) => e.id === id)!);
    const extras = legacyExtras(source.masters, source.bar, source.additional_rules),
      metrics = day ? payrollMetrics(effectiveMetrics(day), excluded) : {};
    const shiftPaid = (e: PayEmployee) =>
      hasShiftPay(models.find((m) => m.id === e.model_id) ?? null, selectRule(rules, e, date));
    // Фонд подразделения делят те, кому начисляется сменная часть и у кого
    // в условиях оплаты включены допродажи.
    const shares = departmentShares({
      date,
      present: present.map((e) => ({
        id: e.id,
        departmentId: dutyDepartments.get(e.id) ?? null,
        eligible:
          shiftPaid(e) &&
          extrasEligible(
            effectivePayModel(models.find((m) => m.id === e.model_id) ?? null, selectRule(rules, e, date)),
            e.role_name,
          ),
      })),
      switchDates,
      days: upsellAmounts,
    });
    if (!day) await enqueueDay(accountId, venueId, date);
    const tipRecipients = present.filter(
      (e) =>
        effectivePayModel(
          models.find((m) => m.id === e.model_id) ?? null,
          selectRule(rules, e, date),
        )?.tips,
    ).length;
    const accruals: Record<string, unknown>[] = present
      .filter((e) => hasShiftPay(models.find((m) => m.id === e.model_id) ?? null, selectRule(rules,e,date)))
      .map((e) => {
        const rule = selectRule(rules, e, date),
          originalModel = effectivePayModel(
            models.find((m) => m.id === e.model_id) ?? null,
            rule,
          );
        const model = originalModel;
        const employeeAttendance = attendance.filter(
          (a) => a.employee_id === e.id && a.status !== "ignored",
        );
        const attendanceIssues = employeeAttendance
          .filter(blocksPayrollAttendance)
          .map((a) => a.issue ?? "Проверьте выход");
        if (positionIssues.has(e.id)) attendanceIssues.push(positionIssues.get(e.id)!);
        if (unresolvedBoundary.length)
          attendanceIssues.push(
            "Персональная смена пересекает границу рабочего дня: проверьте состав команды",
          );
        if (attendance.some((a) => !a.employee_id))
          attendanceIssues.push(
            "Не все участники смены связаны с сотрудниками",
          );
        if (!day || day.status !== "complete")
          attendanceIssues.push("Финансовая смена ещё не завершена");
        const share = shares.get(e.id);
        const departmentId = dutyDepartments.get(e.id) ?? null;
        const extraShare =
          share === "legacy" || share === undefined
            ? undefined
            : share && departmentId
              ? { ...share, department: departmentName(departmentId) }
              : null;
        const result = computeAccrual({
          employee: e,
          model,
          rule,
          date,
          roleCount: present.filter((p) => p.role_name === e.role_name).length,
          tipRecipients,
          metrics: metrics as Record<string, number | null>,
          excluded,
          extra:
            e.role_name === "Мастер"
              ? extras.masters
              : e.role_name === "Бармен"
                ? extras.bar
                : 0,
          attendanceIssues,
          adjustments: adjustments.filter((a) => a.employee_id === e.id),
          experienceStartsOn: settings.experience_starts_on,
          cleanerPresent: present.some((p) => p.role_name === "Клиннер"),
          extraShare,
        });
        return {
          employee_id: e.id,
          rule_version_id: rule?.id ?? null,
          ...result,
          status: result.issues.length ? "review" : "ready",
          calculation_snapshot: {
            role: e.role_name,
            position_name:positionName(e.model_id),
            model: originalModel,
            rule,
            experience_starts_on: settings.experience_starts_on ?? null,
            financial_day_id: day?.id,
            financial_day_version: day?.version,
            extra: extras,
            extra_rule: {id:source.additional_rule_id,config:source.additional_rules},
            ...(extraShare !== undefined && departmentId
              ? { extra_share: { department_id: departmentId, computed_at: upsellUsed[departmentId] ?? null, entitled: extraShare !== null, ...(extraShare ?? {}) } }
              : {}),
            // Источник сотрудника на день: в переходную неделю у источника «Quick Resto»
            // бывают и отметки станции, но расчёт — по кассе.
            source: employeeAttendance.some((a) => a.external_id < 0)
              ? "schedule"
              : e.attendance_source === "workstation"
                ? "workstation"
                : "quickresto",
            schedule_shifts: shifts
              .filter((s) =>
                employeeAttendance.some((a) => a.shift_id === s.id),
              )
              .map((s) => ({
                id: s.id,
                version: s.version,
                model_id: s.payroll_model_id ?? null,
              })),
            attendance_ids: employeeAttendance.map((a) => a.external_id),
          },
        };
      });
    // Monthly salaries are accrued once, independently of POS attendance.
    for (const e of primaryEmployees.filter(
      (e) =>
        e.active && e.attendance_source!=="excluded" &&
        (!e.hired_on || e.hired_on <= date) &&
        date === [`${date.slice(0, 7)}-01`, e.hired_on ?? "", settings.historical_through ? addDays(settings.historical_through, 1) : ""].sort().at(-1),
    )) {
      const rule = selectRule(rules, e, date);
      const model = effectivePayModel(models.find((m) => m.id === e.model_id) ?? null,rule);
      if (!model?.monthly_amount) continue;
      const existing = accruals.find(a=>a.employee_id===e.id);
      if (existing) {
        Object.assign(existing,mergeMonthlyAccrual(existing as unknown as Parameters<typeof mergeMonthlyAccrual>[0],model.monthly_amount,rule,date));
        continue;
      }
      const
        monthlyIssues = [
          ...(!rule ? ["Не задано действующее правило оклада"] : []),

        ],
        manual = adjustments.filter((a) => a.employee_id === e.id),
        approved = manual.filter((a) => a.approved);
      accruals.push({
        employee_id: e.id,
        rule_version_id: rule?.id ?? null,
        salary:
          Number(rule?.monthly_amount ?? model.monthly_amount) +
          approved.reduce((s, a) => s + Number(a.amount), 0),
        tips: 0,
        components: [
          {
            kind: "monthly",
            label: "Оклад за месяц",
            amount: Number(rule?.monthly_amount ?? model.monthly_amount),
            basis: date.slice(0, 7),
            source: "Индивидуальные условия оплаты",
          },
          ...approved.map((a) => ({
            kind: a.kind,
            label: a.reason,
            amount: Number(a.amount),
            basis: "Корректировка",
            source: a.source_ref ?? "Подтверждение управляющим",
          })),
        ],
        issues: [
          ...monthlyIssues,
          ...manual
            .filter((a) => !a.approved)
            .map((a) => `Не подтверждено: ${a.reason}`),
        ],
        status:
          monthlyIssues.length || manual.some((a) => !a.approved)
            ? "review"
            : "ready",
        calculation_snapshot: {
          kind: "monthly",
          model,
          rule,
          source: "sheerly",
          role: e.role_name,
          position_name:positionName(e.model_id),
          financial_day_id: undefined,
          financial_day_version: undefined,
          extra: extras,
          extra_rule: {id:source.additional_rule_id,config:source.additional_rules},
          attendance_ids: [],
        },
      });
    }
    for (const e of employees) {
      if (accruals.some((a) => a.employee_id === e.id)) continue;
      const manual = adjustments.filter((a) => a.employee_id === e.id);
      if (!manual.length) continue;
      const approved = manual.filter((a) => a.approved),
        issues = manual
          .filter((a) => !a.approved)
          .map((a) => `Не подтверждено: ${a.reason}`);
      accruals.push({
        employee_id: e.id,
        rule_version_id: null,
        salary: approved.reduce((s, a) => s + Number(a.amount), 0),
        tips: 0,
        components: approved.map((a) => ({
          kind: a.kind,
          label: a.reason,
          amount: Number(a.amount),
          basis: "Отдельная корректировка",
          source: a.source_ref ?? "Подтверждение управляющим",
        })),
        issues,
        status: issues.length ? "review" : "ready",
        calculation_snapshot: { kind: "adjustment" },
      });
    }
    const cashbox = source.cashbox
      .filter((r) => r.typeTransaction === "cashOut" && Number(r.amount) > 0)
      .flatMap((r) => {
        const recognition = recognizeTipComment(
          String(r.comment ?? ""),
          settings.tip_comments,
        );
        if (!recognition) return [];
        return [
          {
            external_id: Number(r.id),
            amount: Number(r.amount),
            occurred_at: new Date(Number(r.timeEncashment)).toISOString(),
            comment: String(r.comment ?? ""),
            kkm_id: Number((r.kkm as { id: number })?.id),
            recognition,
          },
        ];
      });
    const committed = await admin.rpc("payroll_commit_day", {
      p_input: {
        account_id: accountId,
        venue_id: venueId,
        date,
        lease_token,
        attendance,
        accruals,
        cashbox,
        source: {
          attendance_count: own.length,
          schedule_attendance_count:attendance.filter(a=>a.external_id<0).length,
          station_attendance_count:stationRows.length,
          missing_shifts: unresolvedMissing.map((m) => m.shift.id),
          shift_attendance: marks,
          cross_boundary_ids: unresolvedBoundary.map((r) => r.id),
          cashbox_count: source.cashbox.length,
          extras,
          ...(switchedDepartments.length ? { upsell: upsellUsed } : {}),
          timeZone: source.timeZone,
          window: source.window,
        },
      },
    });
    if (committed.error) throw new Error(committed.error.message);
    // День подразделения мог досчитаться, пока шёл этот расчёт: постановка
    // зарплаты из обработчика допродаж тогда пропущена (день «загружается»).
    // Сверяемся после фиксации и ставим день заново — сбой не отменяет расчёт,
    // день подхватит и планировщик.
    if (switchedDepartments.length) {
      try {
        const after = await admin
          .from<{ department_id: string; computed_at: string | null }[]>("sales_upsell_days")
          .select("department_id,computed_at")
          .eq("account_id", accountId)
          .eq("venue_id", venueId)
          .eq("business_date", date)
          .eq("state", "ready")
          .eq("provisional", false)
          .in("department_id", switchedDepartments);
        if (!after.error && (after.data ?? []).some((d) => d.computed_at !== upsellUsed[d.department_id]))
          await queuePayroll(accountId, venueId, [date]);
      } catch {
        /* планировщик поставит день по времени расчёта допродаж */
      }
    }
    // A balance read failure leaves bonus fines visibly on review; it does not fail a valid salary day.
    try {
      await previewPayrollBonuses(accountId, venueId);
    } catch {
      /* retry on the next completed day */
    }
    // Verified QR withdrawals are accounting evidence. Only configured cash accounts
    // and fully reviewed participants allow automatic financial posting.
    if (settings.tip_category_id) {
      const a = await admin
        .from<Accrual[]>("payroll_accruals")
        .select("*")
        .eq("venue_id", venueId)
        .eq("business_date", date);
      const c = await admin
        .from<Cashbox[]>("payroll_cashbox")
        .select("*")
        .eq("venue_id", venueId)
        .eq("business_date", date);
      if (a.error || c.error)
        throw new Error("Не удалось проверить выдачу чаевых");
      const recipients = (a.data ?? []).filter((a) => a.tips > 0),
        cash = (c.data ?? []).filter((c) =>
          ["review", "ready"].includes(c.state),
        );
      if (
        cash.length &&
        !(c.data ?? []).some((c) =>
          ["posted", "cancelled"].includes(c.state),
        ) &&
        cash.every(
          (c) =>
            c.recognition === "exact" &&
            !c.source_error &&
            settings.cashbox_accounts[String(c.kkm_id)],
        ) &&
        tipMatch(
          recipients,
          cash.reduce((sum, c) => sum + Number(c.amount), 0),
          Number(settings.tip_tolerance),
        ).matches
      ) {
        const payments = tipBatch(
          date,
          recipients,
          cash,
          (c) => settings.cashbox_accounts[String(c.kkm_id)],
          settings.tip_category_id,
        );
        const posted = await admin.rpc("payroll_auto_tips", {
          p_input: { account_id: accountId, venue_id: venueId, date, payments },
        });
        if (posted.error)
          throw new Error("Выдача чаевых требует сверки финансовых настроек");
      }
    }
    return { idle: false, date, employees: accruals.length };
  } catch (e) {
    if (e instanceof Error && e.message === "Смена изменилась. Повторите расчёт зарплаты") {
      await admin.from("payroll_source_days")
        .update({ state: "pending", error: "Расписание изменилось. Пересчёт продолжится автоматически." })
        .eq("venue_id", venueId).eq("business_date", date).eq("lease_token", lease_token);
      return { idle: false, date, error: "Расписание изменилось во время расчёта" };
    }
    if (e instanceof Error && /429|частот|rate.limit/i.test(e.message)) {
      const retryAt = new Date(Date.now() + 60000).toISOString();
      await admin
        .from("sales_settings")
        .update({ provider_retry_at: retryAt })
        .eq("venue_id", venueId)
        .eq("account_id", accountId);
      await admin
        .from("payroll_source_days")
        .update({
          state: "pending",
          error:
            "Quick Resto ограничил частоту запросов. Продолжим автоматически.",
        })
        .eq("venue_id", venueId)
        .eq("business_date", date)
        .eq("lease_token", lease_token);
      return {
        idle: false,
        date,
        error: "Ожидаем разрешения Quick Resto на следующий запрос",
      };
    }
    const reason =
      e instanceof Error && /^Quick Resto.*(403|401)/.test(e.message)
        ? "Нет доступа интеграционной учётки Quick Resto"
        : e instanceof Error && !/Ответ:|Bearer|Basic/i.test(e.message)
          ? e.message.slice(0, 240)
          : "Не удалось прочитать источник зарплаты";
    await admin
      .from("payroll_source_days")
      .update({
        state: "error",
        error: reason,
        synced_at: new Date().toISOString(),
      })
      .eq("venue_id", venueId)
      .eq("business_date", date)
      .eq("lease_token", lease_token);
    return { idle: false, date, error: reason };
  }
}
export async function schedulePayroll() {
  const admin = db();
  const { data: settings } = await admin
    .from<(PaySettings & { sales_settings?: SalesSettings })[]>(
      "payroll_settings",
    )
    .select("*")
    .eq("enabled", true);
  for (const s of settings ?? []) {
    const { data: sales } = await admin
      .from<SalesSettings>("sales_settings")
      .select(salesSettingsColumns)
      .eq("venue_id", s.venue_id)
      .single();
    if (!sales) continue;
    const today = businessDate(
      new Date(),
      sales.timezone,
      sales.day_start_hour,
    );
    const existing = await admin
      .from<{ business_date: string }[]>("payroll_source_days")
      .select("business_date")
      .eq("venue_id", s.venue_id)
      .eq("account_id", s.account_id)
      .or(`business_date.gte.${today.slice(0, 7)}-01`);
    if (existing.error) throw new Error(existing.error.message);
    const known = new Set((existing.data ?? []).map((d) => d.business_date)),
      missing: string[] = [];
    for (
      let date = `${today.slice(0, 7)}-01`;
      date <= today;
      date = addDays(date, 1)
    )
      if (date >= s.starts_on && !known.has(date)) missing.push(date);
    if (missing.length) await queuePayroll(s.account_id, s.venue_id, missing);
    // Допродажи подразделения посчитаны позже зарплаты дня (постановка из
    // обработчика допродаж не прошла или совпала с расчётом) — пересчитать.
    const previousMonth = `${addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-01`;
    const [upsellReady, payrollDays] = await Promise.all([
      admin
        .from<{ business_date: string; state: string; computed_at: string | null }[]>("sales_upsell_days")
        .select("business_date,state,computed_at")
        .eq("account_id", s.account_id)
        .eq("venue_id", s.venue_id)
        .eq("state", "ready")
        .eq("provisional", false)
        .gte("business_date", previousMonth),
      admin
        .from<{ business_date: string; state: string; synced_at: string | null }[]>("payroll_source_days")
        .select("business_date,state,synced_at")
        .eq("account_id", s.account_id)
        .eq("venue_id", s.venue_id)
        .gte("business_date", previousMonth),
    ]);
    if (upsellReady.error) throw new Error(upsellReady.error.message);
    if (payrollDays.error) throw new Error(payrollDays.error.message);
    const stale = staleUpsellPayrollDays(upsellReady.data ?? [], payrollDays.data ?? []).filter(
      (date) => date >= s.starts_on && !(s.historical_through && date <= s.historical_through),
    );
    if (stale.length) await queuePayroll(s.account_id, s.venue_id, stale);
    for (const date of [today, addDays(today, -1)]) {
      if (date < s.starts_on) continue;
      const row = await admin
        .from<{
          state: string;
          synced_at: string | null;
        }>("payroll_source_days")
        .select("state,synced_at")
        .eq("venue_id", s.venue_id)
        .eq("business_date", date)
        .maybeSingle();
      if (row.data?.state === "loading" || row.data?.state === "pending")
        continue;
      const age = row.data?.synced_at
        ? Date.now() - Date.parse(row.data.synced_at)
        : Infinity;
      if (age > (date === today ? 15 * 60000 : 60 * 60000))
        await queuePayroll(s.account_id, s.venue_id, [date]);
    }
  }
}
