// Фразы журнала отметки «Выдал(а)» на рабочей станции (миграция 462):
// `payroll.payout_plan.handed_out` / `hand_out_cancelled`, details
// {rowId, employeeId, name, amount}. Отметка — только «отдал(а) на руки»:
// деньги и строка плана выплат не меняются. Чистый модуль без JSX — его гоняет
// node --test, разметку добавляет payroll-payout.tsx.

export const HAND_OUT_AUDIT_CODES = [
  "payroll.payout_plan.handed_out",
  "payroll.payout_plan.hand_out_cancelled",
] as const;

function money(value: unknown): string | null {
  const n = Number(value);
  if (value == null || !Number.isFinite(n)) return null;
  return `${n.toLocaleString("ru-RU", { maximumFractionDigits: 2 })} ₽`;
}

export function handOutPhrase(code: string, details: Record<string, unknown>): string {
  const name = typeof details.name === "string" && details.name.trim() ? details.name.trim() : "сотруднику";
  if (code === "payroll.payout_plan.hand_out_cancelled") return `снял(а) отметку о выдаче на руки ${name}`;
  const amount = money(details.amount);
  return `отметил(а), что выдал(а) на руки ${name}${amount ? ` · ${amount}` : ""}`;
}
