import { businessDate, dayWindow } from "../sales/time.ts";
import type { Shift } from "@/lib/schedule/types";
import type { PayEmployee, Attendance, AttendanceRule, RoleMarkRule, AttendanceSource, ScheduleReview, ShiftAttendanceSnapshot, StationMark } from "./types";
type AttendanceDraft = Pick<Attendance, "external_id" | "employee_id" | "business_date" |
  "starts_at" | "ends_at" | "shift_id" | "role_name" | "status" | "issue"> & {
  schedule_review_override?: boolean;
};
type QuickRestoClock = {
  id: number;
  owner: { id: number };
  startTime: number;
  endTime?: number | null;
};
const sameInstant = (a: string | null, b: string | null) =>
  a === null || b === null ? a === b : Date.parse(a) === Date.parse(b);

function preserveAttendanceReview(item: AttendanceDraft, prior: Attendance[]) {
  const saved = prior.find((row) => row.external_id === item.external_id);
  return saved?.reviewed_by && saved.employee_id === item.employee_id &&
    sameInstant(saved.starts_at, item.starts_at) && sameInstant(saved.ends_at, item.ends_at)
    ? { ...item, status: saved.status, issue: saved.review_reason ?? item.issue }
    : item;
}

export function reconcileBoundaryClocks(
  clocks: QuickRestoClock[],
  prior: Attendance[],
  employees: PayEmployee[],
) {
  const unresolved: QuickRestoClock[] = [];
  const countable: QuickRestoClock[] = [];
  for (const clock of clocks) {
    const employee = employees.find((person) => person.quickresto_id === clock.owner.id);
    const reviewed = prior.find((row) =>
      row.external_id === clock.id && row.employee_id === employee?.id && row.reviewed_by &&
      Date.parse(row.starts_at) === clock.startTime &&
      (row.ends_at ? Date.parse(row.ends_at) : null) === (clock.endTime ?? null) &&
      (row.status === "confirmed" || row.status === "ignored"),
    );
    if (!reviewed) unresolved.push(clock);
    if (reviewed?.status !== "ignored") countable.push(clock);
  }
  return { unresolved, countable };
}
/** Насколько отметка может отстоять от единственной смены дня, чтобы считаться ею. */
const SAME_DAY_GAP = 4 * 3_600_000;
export function attendanceRuleAtDate(rules:AttendanceRule[],employeeId:string,date:string) {
 return rules.filter(r=>r.employee_id===employeeId&&r.valid_from<=date).sort((a,b)=>b.valid_from.localeCompare(a.valid_from)||b.created_at.localeCompare(a.created_at)||b.id.localeCompare(a.id))[0]??null;
}
/**
 * Должность сотрудника на день не отмечает приход («Отмечает приход» выключен в карточке
 * должности): последняя версия настройки с `valid_from` не позже даты. Нет версий — отмечает.
 */
export function roleNoMarkAtDate(rules:RoleMarkRule[]|undefined,employeeId:string,date:string) {
 const latest=(rules??[]).filter(r=>r.employee_id===employeeId&&r.valid_from<=date)
  .sort((a,b)=>b.valid_from.localeCompare(a.valid_from)||b.created_at.localeCompare(a.created_at)||b.id.localeCompare(a.id))[0];
 return latest?.marks===false;
}
/** Настройки должностей для источника прихода: версии по сотрудникам и дата, с которой они действуют. */
export type RoleMarks = { rules: RoleMarkRule[]; from: string | null | undefined };
/**
 * Источник прихода сотрудника на рабочий день. С `payroll_settings.role_marks_from` его задаёт
 * только должность: не отмечает приход (`roleMarks.rules`) — «по графику», иначе по заведению
 * (с `station_marks_from` — станция, до него — Quick Resto); личные правила не действуют.
 * До `role_marks_from` — как раньше: своё правило, затем по заведению. Прошлые дни не меняются.
 * То же считает `private.payroll_attendance_source` в базе (миграция 492).
 */
export function attendanceSourceAtDate(rules:AttendanceRule[],employeeId:string,date:string,stationMarksFrom:string|null|undefined,roleMarks?:RoleMarks):AttendanceSource {
 const byVenue:AttendanceSource=stationMarksFrom&&date>=stationMarksFrom?"workstation":"quickresto";
 if(roleMarks?.from&&date>=roleMarks.from) return roleNoMarkAtDate(roleMarks.rules,employeeId,date)?"schedule":byVenue;
 return attendanceRuleAtDate(rules,employeeId,date)?.source??byVenue;
}
/** Номера строк табеля из отметок рабочей станции начинаются отсюда (миграция 469). */
export const STATION_FACT_MIN = 9_000_000_000_000_001;
export const isStationFact = (externalId: number) => externalId >= STATION_FACT_MIN;
// A casual worker with a personal Quick Resto code clocks in like staff: the
// mark is the fact, the schedule is only a fallback when there is no mark.
// Смены на записи зарплаты (`payroll_employee_id`) бывают у разового и у
// того, кого перевели из разовых в штат: прошлые смены остаются на записи
// (миграция 396), а признак «разовый» снят. Факт по ним, как и раньше, даёт
// отметка кассы — иначе пересчёт дня после перевода засчитывал бы их по
// графику и терял реальные часы и опоздания. Штатный с источником «график»
// — по графику.
// На рабочей станции отмечается и подменный без кода Quick Resto: ПИН у него есть.
export function clocksOnPayrollShifts(e:PayEmployee|undefined) {
 if(!e||e.attendance_source==="excluded")return false;
 if(e.attendance_source!=="workstation"&&e.quickresto_id===null)return false;
 return e.casual||e.attendance_source!=="schedule";
}
// Смены человека, на которые ложится его отметка: на учётной записи и — у
// разового или бывшего разового — на записи зарплаты.
function ownShifts(e:PayEmployee,shifts:Shift[]) {
 return shifts.filter((s)=>s.published&&((clocksOnPayrollShifts(e)&&s.payroll_employee_id===e.id)||(!!e.local_user_id&&s.user_id===e.local_user_id)));
}
// The employee a shift belongs to in payroll, regardless of the fact source.
function shiftEmployee(shift:Shift,employees:PayEmployee[]) {
 return shift.payroll_employee_id?employees.find(e=>e.id===shift.payroll_employee_id):shift.user_id?employees.find(e=>e.local_user_id===shift.user_id):undefined;
}
// The employee whose fact for this shift comes from the published schedule.
function plannedEmployee(shift:Shift,employees:PayEmployee[]) {
 return shift.payroll_employee_id?employees.find(e=>e.id===shift.payroll_employee_id&&e.attendance_source!=="excluded"&&!clocksOnPayrollShifts(e)):employees.find(e=>e.local_user_id&&e.local_user_id===shift.user_id&&e.attendance_source==="schedule");
}
function scheduledAttendance(shift: Shift, employee: PayEmployee | undefined, date: string): AttendanceDraft {
  if (!Number.isSafeInteger(shift.payroll_fact_id) || shift.payroll_fact_id! >= 0)
    throw new Error("Не задан ID записи графика");
  return {
    external_id: shift.payroll_fact_id!,
    employee_id: employee?.id ?? null,
    business_date: date,
    starts_at: shift.starts_at,
    ends_at: shift.ends_at,
    shift_id: shift.id,
    role_name: employee?.role_name ?? "",
    status: "confirmed",
    issue: null,
  };
}
export function reconcileAttendance(
  rows: QuickRestoClock[],
  employees: PayEmployee[],
  shifts: Shift[],
  date: string,
  timezone: string,
  hour: number,
  /** Строки табеля из отметок рабочей станции (`stationAttendance`). */
  stationRows: AttendanceDraft[] = [],
) {
  const starts = businessDate(new Date(), timezone, hour),
    future = date >= starts;
  const matched = new Set<string>();
  const scheduled = shifts.filter(
    (s) =>
      plannedEmployee(s,employees) &&
      s.published &&
      Date.parse(s.ends_at) <= Date.now() &&
      businessDate(new Date(s.starts_at), timezone, hour) === date,
  );
  const items = rows
    .filter(
      (r) =>
        !employees.some(e=>(e.attendance_source==="schedule"||e.attendance_source==="excluded"||e.attendance_source==="workstation")&&e.quickresto_id!==null&&e.quickresto_id===Number(r.owner?.id)) && !scheduled.some((s) =>
          employees.some(
            (e) =>
              e.id === plannedEmployee(s,employees)?.id &&
              Number(e.quickresto_id) === Number(r.owner?.id),
          ),
        ),
    )
    .map((r) => {
      const e = employees.find(
        (e) => Number(e.quickresto_id) === Number(r.owner?.id),
      );
      const own = e ? ownShifts(e, shifts) : [];
      const overlapping = own.filter(
        (s) =>
          Date.parse(s.starts_at) < (r.endTime ?? r.startTime + 86400000) &&
          Date.parse(s.ends_at) > r.startTime,
      );
      // Пришёл раньше смены или открыл личную смену ещё раз после закрытия:
      // отметка не пересекается со сменой, но это тот же рабочий день и
      // единственная смена сотрудника в нём — значит, она и есть.
      // Не дальше SAME_DAY_GAP от смены: утренняя отметка при вечерней смене —
      // не «пришёл раньше», её разбирает управляющий.
      const clockEnd = r.endTime ?? r.startTime;
      const sameDay = overlapping.length
        ? []
        : own.filter((s) => businessDate(new Date(s.starts_at), timezone, hour) === date);
      const near = (s: Shift) =>
        clockEnd >= Date.parse(s.starts_at) - SAME_DAY_GAP && r.startTime <= Date.parse(s.ends_at) + SAME_DAY_GAP;
      const candidates = overlapping.length ? overlapping : sameDay.length === 1 && near(sameDay[0]) ? sameDay : [];
      const shift = candidates.length === 1 ? candidates[0] : null;
      if (shift) matched.add(shift.id);
      let status: Attendance["status"] = "confirmed",
        issue: string | null = null;
      if (!e) {
        status = "unlinked";
        issue = "Сотрудник Quick Resto не связан с оплатой труда";
      } else if (!r.endTime) {
        status = "open";
        issue = "Личная смена ещё не закрыта";
      } else if (
        businessDate(new Date(r.startTime), timezone, hour) !== date ||
        (r.endTime !== null &&
          r.endTime !== undefined &&
          r.endTime >= dayWindow(date, timezone, hour).end)
      ) {
        status = "deviation";
        issue = "Личная смена пересекает границу рабочего дня";
      } else if (candidates.length > 1) {
        status = "deviation";
        issue = "Несколько подходящих смен в графике";
      } else if (!shift) {
        status = "unplanned";
        issue = "Фактический выход без опубликованной смены в Sheerly";
      }
      return {
        external_id: r.id,
        employee_id: e?.id ?? null,
        business_date: date,
        starts_at: new Date(r.startTime).toISOString(),
        ends_at: r.endTime ? new Date(r.endTime).toISOString() : null,
        shift_id: shift?.id ?? null,
        role_name: e?.role_name ?? "",
        status,
        issue,
      };
    });
  for (const row of stationRows) if (row.shift_id) matched.add(row.shift_id);
  const scheduleItems = scheduled.map((s) => {
    const e = plannedEmployee(s,employees);
    matched.add(s.id);
    return scheduledAttendance(s, e, date);
  });
  const missing = future
    ? []
    : shifts
        .filter(
          (s) => {
            const owner = shiftEmployee(s, employees);
            return s.published &&
            (s.payroll_employee_id ? clocksOnPayrollShifts(owner) : !!s.user_id &&
              !employees.some(e=>e.local_user_id===s.user_id&&(e.attendance_source==="schedule"||e.attendance_source==="excluded"))) &&
            Date.parse(s.ends_at) <= Date.now() &&
            !matched.has(s.id) &&
            businessDate(new Date(s.starts_at), timezone, hour) === date;
          },
        )
        .map((s) => ({
          shift: s,
          employee: shiftEmployee(s, employees),
        }));
  return { items: [...items, ...stationRows, ...scheduleItems], missing };
}

/**
 * Строки табеля из отметок рабочей станции за рабочий день.
 *
 * У кого приход на этот день считается по станции — все отметки. Приход — время
 * отметки как есть (строкой из базы: `Date` обрезал бы микросекунды, и табель
 * не узнал бы отметку), уход — конец смены по графику.
 *
 * Смена (решения Павла 01.12.2026, то же правило, что при самой отметке — 469
 * `ws_check_in_mark`): та, что записана в отметке, если это своя опубликованная
 * смена того же рабочего дня, ещё свободная и кончается после отметки; иначе —
 * первая своя смена этого дня, которая кончается после отметки, как бы рано
 * человек ни пришёл. Отметки идут по времени, и смена достаётся самой ранней
 * подходящей отметке человека. Отметка после конца всех своих смен дня к ним не
 * относится — приход не может быть позже ухода.
 *
 * Не нашлось смены: если первая подходящая смена уже занята другой отметкой (так
 * бывает только после правки графика — повторный ввод ПИНа во время смены отметку
 * не пишет), — «Повторная отметка», не учитывается и день не держит; на более
 * позднюю смену такая отметка не переходит. Иначе — «Отметка без смены» без ухода:
 * день не оплачивается, пока управляющий не решит.
 *
 * Переходная неделя: у кого приход по Quick Resto в день до даты перехода
 * заведения (`stationMarksFrom`), в табель идут только отметки станции,
 * привязанные к смене, — рядом с отметками Quick Resto (опоздание — по более
 * ранней, `payroll_generate_discipline`). Отметки без смены и повторные в это
 * время в табель не попадают и оплату не держат. После даты перехода (или в
 * заведении без неё) правило «Quick Resto» — только касса, без отметок станции.
 */
export function stationAttendance(
  marks: StationMark[],
  shifts: Shift[],
  employees: PayEmployee[],
  date: string,
  timezone: string,
  hour: number,
  /** Дата перехода заведения на станцию (`payroll_settings.station_marks_from`). */
  stationMarksFrom: string | null = null,
): AttendanceDraft[] {
  const transition = !!stationMarksFrom && date < stationMarksFrom;
  const counted = marks
    .filter((m) => m.business_date === date &&
      employees.some((e) => e.id === m.employee_id &&
        (e.attendance_source === "workstation" || (transition && e.attendance_source === "quickresto"))))
    .sort((a, b) => Date.parse(a.marked_at) - Date.parse(b.marked_at) || a.fact_id - b.fact_id);
  const taken = new Set<string>();
  const rows: AttendanceDraft[] = [];
  for (const m of counted) {
    const e = employees.find((person) => person.id === m.employee_id)!;
    const at = Date.parse(m.marked_at);
    // Своя смена этого дня, которая кончается после отметки: приход не позже ухода.
    const suits = (s: Shift) => Date.parse(s.ends_at) > at;
    const sameDay = ownShifts(e, shifts)
      .filter((s) => businessDate(new Date(s.starts_at), timezone, hour) === date && suits(s))
      .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at) || a.id.localeCompare(b.id));
    const free = (s: Shift) => !taken.has(`${e.id}:${s.id}`);
    const recorded = sameDay.find((s) => s.id === m.shift_id);
    // Первая своя смена, которая кончается после отметки; занята — отметка повторная.
    const first = sameDay[0];
    const shift = recorded && free(recorded) ? recorded : first && free(first) ? first : null;
    const repeat = !shift && sameDay.length > 0;
    if (shift) taken.add(`${e.id}:${shift.id}`);
    // Переходная неделя: только отметки, привязанные к смене.
    if (e.attendance_source !== "workstation" && !shift) continue;
    const base = {
      external_id: m.fact_id,
      employee_id: e.id,
      business_date: date,
      starts_at: m.marked_at,
      role_name: e.role_name,
    };
    rows.push(shift
      ? { ...base, ends_at: shift.ends_at, shift_id: shift.id, status: "confirmed", issue: null }
      : repeat
        ? { ...base, ends_at: null, shift_id: null, status: "ignored", issue: "Повторная отметка: смена уже отмечена" }
        : { ...base, ends_at: null, shift_id: null, status: "unplanned", issue: "Отметка без смены" });
  }
  return rows;
}

/**
 * Строки табеля для часов и времени прихода на экране: в переходную неделю у смены
 * бывает и отметка Quick Resto, и отметка станции. Строка станции убирается, если у
 * того же сотрудника в тот же рабочий день есть неисключённая отметка Quick Resto,
 * которая привязана к той же смене или не привязана ни к какой («Без графика»,
 * «Несколько подходящих смен», незакрытая), но пересекается со строкой станции
 * (её приход — уход по графику; незакрытая отметка Quick Resto — до бесконечности).
 * Оставшейся отметке Quick Resto приход ставится более ранний из двух — так же,
 * как считает опоздание `payroll_generate_discipline`; уход — её собственный.
 * Иначе часы смены удвоились бы. Оплата от этого не зависит: начисление — одно на
 * сотрудника и день.
 */
export function withoutDuplicateStationFacts<T extends {
  external_id: number; employee_id: string | null; shift_id: string | null; status: string;
  business_date: string; starts_at: string; ends_at: string | null;
}>(rows: T[]): T[] {
  const pairs = (station: T, qr: T) =>
    isStationFact(station.external_id) && !!station.shift_id && station.status !== "ignored" &&
    !isStationFact(qr.external_id) && qr.external_id > 0 && qr.status !== "ignored" &&
    qr.employee_id === station.employee_id && qr.business_date === station.business_date &&
    (qr.shift_id === station.shift_id ||
      (!qr.shift_id && Date.parse(qr.starts_at) < Date.parse(station.ends_at ?? station.starts_at) &&
        (qr.ends_at === null || Date.parse(qr.ends_at) > Date.parse(station.starts_at))));
  const dropped = new Set<T>();
  const earliest = new Map<T, string>();
  for (const station of rows) {
    const qr = rows.find((other) => other !== station && pairs(station, other));
    if (!qr) continue;
    dropped.add(station);
    const current = earliest.get(qr) ?? qr.starts_at;
    if (Date.parse(station.starts_at) < Date.parse(current)) earliest.set(qr, station.starts_at);
  }
  return rows.filter((row) => !dropped.has(row))
    .map((row) => earliest.has(row) ? { ...row, starts_at: earliest.get(row)! } : row);
}

export function applyScheduleReviews(
  reconciled: { items: AttendanceDraft[]; missing: ReturnType<typeof reconcileAttendance>["missing"] },
  shifts: Shift[],
  reviews: ScheduleReview[],
  date: string,
  fallbackFrom: string | null,
  { prior = [], boundaryClocks = [], confirmedOnAnotherDay = [], employees = [] }: {
    prior?: Attendance[];
    /** Сотрудники с источником на день — подпись источника отметки (`markSource`). */
    employees?: PayEmployee[];
    boundaryClocks?: QuickRestoClock[];
    confirmedOnAnotherDay?: Attendance[];
  } = {},
) {
  const countedElsewhere = (shiftId: string | null, employeeId: string | null, startsAt: string, endsAt: string | null) =>
    !!shiftId && !!employeeId && !!endsAt && confirmedOnAnotherDay.some((fact) =>
      fact.shift_id === shiftId && fact.employee_id === employeeId &&
      Date.parse(fact.starts_at) < Date.parse(endsAt) &&
      !!fact.ends_at && Date.parse(fact.ends_at) > Date.parse(startsAt),
    );
  const reviewByShift = new Map(reviews.flatMap((review) => {
    const shift = shifts.find((s) => s.id === review.shift_id);
    if (!shift?.published || shift.user_id !== review.snapshot.user_id ||
        (shift.payroll_employee_id ?? null) !== (review.snapshot.payroll_employee_id ?? null) ||
        Date.parse(shift.starts_at) !== Date.parse(review.snapshot.starts_at) ||
        Date.parse(shift.ends_at) !== Date.parse(review.snapshot.ends_at)) return [];
    return [[shift.id, { review, shiftVersion: shift.version }] as const];
  }));
  const marks: Record<string, ShiftAttendanceSnapshot> = {};
  const items = reconciled.items.filter((item) => item.external_id > 0 ||
    !countedElsewhere(item.shift_id, item.employee_id, item.starts_at, item.ends_at),
  ).map((unreviewed) => {
    const item = preserveAttendanceReview(unreviewed, prior);
    const entry = item.shift_id ? reviewByShift.get(item.shift_id) : undefined;
    const review = entry?.review;
    if (!entry || review?.employee_id !== item.employee_id || !review?.decision) return item;
    const state = review.decision === "exclude" ? "excluded" : "included";
    marks[review.shift_id] = {
      state,
      shiftVersion: entry.shiftVersion,
      reason: review.reason,
      hasQuickResto: item.external_id > 0,
      markSource: (employees.find((e) => e.id === item.employee_id)?.attendance_source ??
        (isStationFact(item.external_id) ? "workstation" : "quickresto")) === "workstation" ? "workstation" : "quickresto",
    };
    return review.decision === "exclude"
      ? { ...item, status: "ignored" as const, issue: review.reason, schedule_review_override: true }
      : { ...unreviewed, schedule_review_override: true };
  });
  const missing = [];
  const qrEmployees = new Set(items.filter((item) =>
    item.external_id > 0 && item.status !== "ignored",
  ).map((item) => item.employee_id));
  for (const entry of reconciled.missing) {
    const { shift, employee } = entry;
    const savedReview = reviewByShift.get(shift.id)?.review;
    const review = savedReview?.employee_id === (employee?.id ?? null) ? savedReview : undefined;
    const start = Date.parse(shift.starts_at), end = Date.parse(shift.ends_at);
    if (employee && countedElsewhere(shift.id, employee.id, shift.starts_at, shift.ends_at)) continue;
    const crossBoundary = !!employee && boundaryClocks.some((clock) =>
      clock.owner.id === employee.quickresto_id && clock.startTime < end &&
      (clock.endTime ?? clock.startTime + 86400000) > start,
    );
    // hasQuickResto — «у человека есть отметка за день» (имя поля историческое, оно лежит в
    // сохранённых снимках); откуда отметка или где её нет — markSource, по нему подпись.
    const hasQuickResto = crossBoundary || (!!employee && qrEmployees.has(employee.id));
    // Откуда сотрудник отмечается на этот день — по его источнику, а не по тому, какая
    // отметка нашлась (в переходную неделю у источника «Quick Resto» бывают и отметки станции).
    const markSource: ShiftAttendanceSnapshot["markSource"] = !crossBoundary && employee?.attendance_source === "workstation"
      ? "workstation" : "quickresto";
    const details = { shiftVersion: shift.version, hasQuickResto, crossBoundary, markSource };
    if (review && (!review.decision || review.decision === "exclude")) {
      marks[shift.id] = { ...details, state: "excluded", reason: review.reason };
      continue;
    }
    const previousFact = employee && prior.find((fact) =>
      fact.external_id === shift.payroll_fact_id && fact.shift_id === shift.id &&
      fact.employee_id === employee.id &&
      Date.parse(fact.starts_at) === Date.parse(shift.starts_at) &&
      !!fact.ends_at && Date.parse(fact.ends_at) === Date.parse(shift.ends_at),
    );
    const reviewedExclusion = previousFact?.status === "ignored" && !!previousFact.reviewed_by;
    // A casual worker without a mark is still paid by the schedule, as before
    // the worker had a Quick Resto code.
    const automatic = shift.payroll_employee_id && clocksOnPayrollShifts(employee)
      ? !hasQuickResto
      : fallbackFrom && Date.parse(shift.starts_at) >= Date.parse(fallbackFrom) &&
        (employee?.active || previousFact?.status === "confirmed") && !hasQuickResto;
    if (employee && (reviewedExclusion || (!crossBoundary && (review?.decision === "include" || automatic)))) {
      const scheduled = scheduledAttendance(shift, employee, date);
      const included = !crossBoundary && review?.decision === "include";
      const fact = included
        ? { ...scheduled, schedule_review_override: true }
        : preserveAttendanceReview(scheduled, prior);
      marks[shift.id] = included
        ? { ...details, state: "included", reason: review.reason }
        : fact.status === "ignored"
          ? { ...details, state: "excluded", reason: fact.issue ?? undefined }
          : { ...details, state: "scheduled" };
      items.push(fact);
    } else {
      missing.push(entry);
      marks[shift.id] = { ...details, state: "missing" };
    }
  }
  return { items, missing, marks };
}

// Schedule discrepancies are informational. Only missing or ambiguous cash-register facts block salary.
export function blocksPayrollAttendance(
  a: Pick<Attendance, "status" | "issue" | "ends_at">,
) {
  return (
    a.status !== "ignored" &&
    (a.status === "unlinked" ||
      a.status === "open" ||
      !a.ends_at ||
      (a.status === "deviation" && !!a.issue?.includes("границ")))
  );
}

export function payrollFactRows<T extends {owner:{id:number}}>(rows:T[],employees:PayEmployee[]):T[] {
 return rows.filter(r=>!employees.some(e=>e.attendance_source==="excluded"&&e.quickresto_id!==null&&e.quickresto_id===Number(r.owner.id)));
}
