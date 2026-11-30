// Отказ базы в ПИНе кассы (триггеры ПИНа, миграция 467): причина для пользователя или null,
// если ошибка о другом.
export function pinRejectionReason(error: { message?: string } | null | undefined): string | null {
  const message = error?.message ?? "";
  if (message.includes("ПИН — 4 цифры")) return "в нём не 4 цифры";
  if (message.includes("Этот ПИН уже занят в заведении")) return "он уже занят в заведении";
  return null;
}
