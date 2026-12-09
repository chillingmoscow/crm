/** Статус работы с контрагентом. Общий для сервера и браузера. */
export type CounterpartyStatus = "main" | "working" | "backup" | "paused";

export const COUNTERPARTY_STATUSES: { value: CounterpartyStatus; label: string; tone: "success" | "info" | "warning" | "neutral" }[] = [
  { value: "main", label: "Основной", tone: "success" },
  { value: "working", label: "Работаем", tone: "info" },
  { value: "backup", label: "Запасной", tone: "warning" },
  { value: "paused", label: "Не работаем", tone: "neutral" },
];

export function isCounterpartyStatus(value: unknown): value is CounterpartyStatus {
  return COUNTERPARTY_STATUSES.some((s) => s.value === value);
}

export function counterpartyStatusLabel(value: string): string {
  return COUNTERPARTY_STATUSES.find((s) => s.value === value)?.label ?? "Работаем";
}
