/**
 * Чем закончился запрос смены почты, ссылку которого уже использовали.
 *
 * `email_change_requests.consumed_at` ставят и подтверждение, и отмена, поэтому
 * по самой записи их не различить. Сверяем нынешнюю почту для входа с новой:
 * `changed` — вход уже с новой; `not_changed` — нет (отменили или почту потом
 * сменили ещё раз); `unknown` — почту прочитать не удалось, исход не называем.
 */
export type EmailChangeOutcome = "changed" | "not_changed" | "unknown";

export function emailChangeOutcome(
  currentEmail: string | null | undefined,
  newEmail: string,
): EmailChangeOutcome {
  const current = currentEmail?.trim().toLowerCase();
  if (!current) return "unknown";
  return current === newEmail.trim().toLowerCase() ? "changed" : "not_changed";
}
