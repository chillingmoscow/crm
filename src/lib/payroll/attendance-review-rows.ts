import { businessDate } from "../sales/time.ts";
import { attendanceSourceAtDate, isStationFact } from "./attendance.ts";
import type { Attendance, AttendanceSource, PayrollData } from "./types";

/**
 * Строки сверки выходов за месяц (или один рабочий день): отметки Quick Resto
 * и рабочей станции и опубликованные смены без отметки. Один расчёт на экран «Сверка отметок» и
 * на уведомления «N выходов ждут проверки» в «Расписании» и «Зарплате» —
 * чтобы число в уведомлении совпадало со списком «На проверке».
 */
export type AttendanceReviewRow = {
  id: string;
  employee: string;
  avatar: string | null;
  tone?: string | null;
  role: string;
  date: string;
  plan: string;
  actual: string;
  status: Attendance["status"];
  issue: string | null;
  attendance: Attendance | null;
  plannedShift: PayrollData["plannedShifts"][number] | null;
  noShow: boolean;
  awaitingSource: boolean;
  /** Откуда отметка; у смены без отметки — откуда сотрудник должен был отметиться. */
  source: AttendanceSource | null;
};

export type AttendanceReviewInput = Pick<
  PayrollData,
  "attendance" | "plannedShifts" | "sources" | "scheduleReviews" | "employees" | "timezone" | "dayStartHour"
> & {
  /** Правила источника прихода и дата перехода на станцию — для подписи «нет отметки». */
  attendanceRules?: PayrollData["attendanceRules"];
  roleMarkRules?: PayrollData["roleMarkRules"];
  settings?: { station_marks_from?: string | null; role_marks_from?: string | null } | null;
};

/** Подпись источника отметки для экрана. */
export const ATTENDANCE_SOURCE_LABEL: Record<AttendanceSource, string> = {
  quickresto: "Quick Resto",
  workstation: "Рабочая станция",
  schedule: "По графику",
  excluded: "Не учитывается",
};

/** Источник строки табеля: колонка из базы, иначе — по номеру записи. */
export function attendanceMarkSource(a: Pick<Attendance, "source" | "external_id">): AttendanceSource {
  return a.source ?? (a.external_id < 0 ? "schedule" : isStationFact(a.external_id) ? "workstation" : "quickresto");
}

/**
 * Отметка станции на уже отмеченную смену (после правки графика; повторный ввод ПИНа во
 * время смены отметку не пишет): не учитывается сама, решения не ждёт.
 */
export function isRepeatStationMark(a: Pick<Attendance, "status" | "reviewed_by" | "issue">): boolean {
  return a.status === "ignored" && !a.reviewed_by && !!a.issue?.startsWith("Повторная отметка");
}

export function attendanceReviewRows(
  data: AttendanceReviewInput,
  month: string,
  date?: string,
  now: number = Date.now(),
): AttendanceReviewRow[] {
  const time = (value: string) =>
    new Date(value).toLocaleTimeString("ru-RU", {
      timeZone: data.timezone,
      hour: "2-digit",
      minute: "2-digit",
    });
  const employees = new Map(data.employees.map((employee) => [employee.id, employee]));
  const staff = new Map(data.employees.map((employee) => [employee.local_user_id, employee]));
  const shifts = new Map(data.plannedShifts.map((shift) => [shift.id, shift]));
  const linkedShifts = new Set(
    data.attendance.filter((record) => record.status !== "ignored").map((record) => record.shift_id),
  );
  const sources = new Map(data.sources.map((source) => [source.business_date, source]));
  const reviews = new Map(data.scheduleReviews.map((review) => [review.shift_id, review]));
  const actual = data.attendance
    .filter((a) => (date ? a.business_date === date : a.business_date.startsWith(month)))
    .map((a): AttendanceReviewRow => {
      const e = a.employee_id ? employees.get(a.employee_id) : undefined;
      const shift = a.shift_id ? shifts.get(a.shift_id) : undefined;
      const source = attendanceMarkSource(a);
      return {
        id: a.id,
        employee: e?.name ?? `${ATTENDANCE_SOURCE_LABEL[source]} · ${a.external_id}`,
        avatar: e?.avatar_url ?? null,
        tone: e?.department_color,
        role: a.role_name,
        date: a.business_date,
        plan: shift ? `${time(shift.starts_at)}–${time(shift.ends_at)}` : "—",
        actual: `${time(a.starts_at)}–${a.ends_at ? time(a.ends_at) : "…"}`,
        status: a.status,
        issue: a.reviewed_by ? a.review_reason : a.issue,
        attendance: a,
        plannedShift: null,
        noShow: false,
        awaitingSource: false,
        source,
      };
    });
  const missing = data.plannedShifts
    .filter(
      (s) =>
        s.published &&
        s.user_id &&
        businessDate(new Date(s.starts_at), data.timezone, data.dayStartHour).startsWith(month) &&
        Date.parse(s.ends_at) < now &&
        !linkedShifts.has(s.id),
    )
    .map((s): AttendanceReviewRow => {
      const day = businessDate(new Date(s.starts_at), data.timezone, data.dayStartHour),
        source = sources.get(day),
        e = staff.get(s.user_id);
      const review = reviews.get(s.id);
      const reviewed =
        review &&
        review.snapshot.user_id === s.user_id &&
        Date.parse(review.snapshot.starts_at) === Date.parse(s.starts_at) &&
        Date.parse(review.snapshot.ends_at) === Date.parse(s.ends_at)
          ? review
          : null;
      // «Засчитать» из сверки или расписания — выход по графику; запись без
      // решения или «не учитывать» — смена не оплачивается (невыход).
      const included = reviewed?.decision === "include";
      // Откуда сотрудник должен был отметиться: с перехода заведения — рабочая станция.
      const expected = e
        ? attendanceSourceAtDate(data.attendanceRules ?? [], e.id, day, data.settings?.station_marks_from, { rules: data.roleMarkRules ?? [], from: data.settings?.role_marks_from })
        : data.settings?.station_marks_from && day >= data.settings.station_marks_from
          ? "workstation"
          : "quickresto";
      return {
        id: s.id,
        employee: e?.name ?? s.title,
        avatar: e?.avatar_url ?? null,
        tone: e?.department_color,
        role: e?.role_name ?? "",
        date: day,
        plan: `${time(s.starts_at)}–${time(s.ends_at)}`,
        actual: included ? `${time(s.starts_at)}–${time(s.ends_at)}` : "—",
        status: included ? "confirmed" : reviewed ? "ignored" : "missing",
        issue:
          reviewed?.reason ??
          (source?.state === "complete"
            ? expected === "workstation"
              ? "Нет отметки о смене на рабочей станции"
              : "В Quick Resto нет отметки выхода"
            : "Источник ещё не проверен. Отсутствие данных не означает невыход."),
        attendance: null,
        plannedShift: s,
        noShow: !!reviewed && !included,
        awaitingSource: !reviewed && source?.state !== "complete",
        source: expected,
      };
    });
  return [
    ...actual,
    ...missing.filter((row) => {
      if (date && row.date !== date) return false;
      const source = sources.get(row.date);
      return row.noShow || source?.state !== "complete" || source.missing_shifts?.includes(row.id);
    }),
  ];
}

/** Строка ждёт решения: данные за день получены, а выход не подтверждён и не исключён. */
export function needsAttendanceReview(row: AttendanceReviewRow) {
  return !row.awaitingSource && !["confirmed", "ignored"].includes(row.status);
}

/**
 * Отметка станции без смены, по которой ещё нет решения. На главной она — отдельный пункт
 * «Отметка без смены» (shiftless-marks.ts), поэтому в «N выходов ждут проверки» не входит.
 */
export function isStationShiftlessMark(row: AttendanceReviewRow) {
  return row.source === "workstation" && row.status === "unplanned" &&
    !!row.attendance && !row.attendance.shift_id && !row.attendance.reviewed_by;
}

/** Счётчик главной «N выходов ждут проверки»: всё, что ждёт решения, кроме отметок без смены. */
export function countsInAttendanceAttention(row: AttendanceReviewRow) {
  return needsAttendanceReview(row) && !isStationShiftlessMark(row);
}

export type AttendanceDecision = "confirm" | "ignore";

/**
 * Можно ли принять решение по строке прямо сейчас. `null` — можно; иначе
 * причина, которую показываем на неактивной кнопке. Права
 * проверяет вызывающий: здесь только то, что зависит от самой строки.
 */
export function attendanceDecisionBlock(
  row: AttendanceReviewRow,
  decision: AttendanceDecision,
  { canReviewSchedule }: { canReviewSchedule: boolean },
): string | null {
  if (row.awaitingSource) return "Данные за этот рабочий день ещё не загружены";
  if (row.attendance) {
    if (!row.attendance.employee_id)
      return "Сначала свяжите сотрудника Quick Resto с карточкой сотрудника";
    if (decision === "confirm" && !row.attendance.ends_at)
      return row.source !== "workstation"
        ? "Смена в Quick Resto не закрыта: закройте её на кассе"
        : row.attendance.status === "unplanned"
          ? "У отметки нет смены в графике: поставьте смену — уход возьмётся из неё"
          : "К отметке подходит несколько смен: оставьте в графике одну";
    return null;
  }
  if (row.plannedShift) {
    if (row.noShow || row.status === "confirmed") return "Решение по смене уже принято";
    if (decision === "confirm" && !canReviewSchedule)
      return "Засчитать смену можно с правом просмотра всего расписания";
    return null;
  }
  return "Для этой строки решение недоступно";
}

/** Подпись состояния строки: общая метка статуса, кроме случаев отметок станции. */
export function attendanceStatusLabel(row: AttendanceReviewRow, labels: Record<Attendance["status"], string>): string {
  if (row.noShow) return "Невыход подтверждён";
  if (row.awaitingSource) return "Ожидаем данные";
  if (row.plannedShift && row.status === "confirmed") return "Засчитана";
  const a = row.attendance;
  if (a && isRepeatStationMark(a)) return "Повторная отметка";
  if (a && row.source === "workstation" && a.status === "unplanned") return "Отметка без смены";
  return labels[row.status];
}

/** Что значит строка для зарплаты и что с ней сделать (панель строки в «Сверке отметок»). */
export function attendanceExplanation(row: AttendanceReviewRow): string {
  if (row.awaitingSource)
    return "Данные за этот рабочий день ещё не загружены. Отсутствие данных не означает невыход: решение станет доступно после загрузки.";
  if (row.noShow) return "Невыход подтверждён: смена не оплачивается.";
  const station = row.source === "workstation";
  if (row.plannedShift)
    return row.status === "confirmed"
      ? "Выход засчитан по графику и оплачивается."
      : `Смена в графике есть, а отметки ${station ? "на рабочей станции" : "в Quick Resto"} нет. Пока решения нет, смена не оплачивается. Подтвердите выход, если сотрудник работал, или «Не учитывать», если он не вышел.`;
  const a = row.attendance;
  if (!a) return "";
  if (isRepeatStationMark(a))
    return "Отметка станции относится к смене, которая уже отмечена (так бывает, если график поправили после отметки). Повторная отметка не учитывается и решения не требует: приход считается по первой.";
  if (a.status === "ignored") return "Отметка исключена: выход не оплачивается.";
  if (a.status === "confirmed")
    return a.reviewed_by
      ? "Выход подтверждён и оплачивается."
      : "Отметка совпала с графиком, выход оплачивается.";
  if (station && a.status === "unplanned")
    return "Сотрудник отметил приход на рабочей станции, а смены в опубликованном графике нет. Пока смены нет, у отметки нет ухода и день не оплачивается. Поставьте смену в графике — отметка привяжется к ней, уход возьмётся из смены и опоздание посчитается при пересчёте дня. Если отметка ошибочная, выберите «Не учитывать».";
  if (station && !a.ends_at)
    return "К отметке подходит несколько смен в графике, поэтому начисление за день ждёт. Оставьте сотруднику одну смену в графике или выберите «Не учитывать», если отметка ошибочная.";
  if (a.status === "unplanned")
    return "В Quick Resto есть отметка, а смены в опубликованном графике нет. Выход уже идёт в зарплату. Подтвердите его, если это замена или подработка, или «Не учитывать», если отметка ошибочная.";
  if (a.status === "unlinked")
    return "Сотрудник Quick Resto не связан с сотрудником в Sheerly, поэтому начисление за день ждёт. Свяжите его в карточке сотрудника: отметка пересчитается сама.";
  if (a.status === "open" || !a.ends_at)
    return "Смена в Quick Resto не закрыта, поэтому начисление за день ждёт. Закройте смену на кассе: отметка обновится сама. Если отметка ошибочная, выберите «Не учитывать».";
  return a.issue?.includes("границ")
    ? "Отметка выходит за границы рабочего дня, поэтому начисление ждёт решения. Подтвердите выход, если сотрудник работал, или «Не учитывать»."
    : "К отметке подходит несколько смен в графике. Выход оплачивается; подтвердите его или «Не учитывать», если отметка ошибочная.";
}
