// Фраза журнала отметки прихода на рабочей станции (миграция 469):
// `payroll.attendance.checked_in`, entity_type 'payroll_employee', details
// {markId, shiftId, stationId, name}. Автор — сам отметившийся сотрудник; у
// подменного учётной записи нет, автор пустой — лента подписывает «Система».
// Значения ПИНа в журнале нет. Чистый модуль без JSX — его гоняет node --test,
// разметку добавляет format.tsx.

export const CHECK_IN_AUDIT_CODE = "payroll.attendance.checked_in";

export function checkInPhrase(
  details: Record<string, unknown>,
  hasActor: boolean,
): { text: string; lines: string[] } {
  const name = typeof details.name === "string" ? details.name.trim() : "";
  const lines = details.shiftId ? [] : ["Без смены в графике — ждёт решения в «Сверке отметок»"];
  // Сотрудник отметился сам — его имя уже стоит автором перед фразой.
  if (hasActor) return { text: "отметил(а) приход на рабочей станции", lines };
  return { text: `записал(а) приход на рабочей станции · ${name || "Сотрудник"}`, lines };
}
