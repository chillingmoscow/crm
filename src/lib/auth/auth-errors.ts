export const RATE_LIMIT_MESSAGE = "Слишком много попыток, подождите минуту";

/**
 * GoTrue отвечает на частые попытки входа, регистрации и писем статусом 429
 * (коды `over_request_rate_limit`, `over_email_send_rate_limit` …), а на
 * повторное письмо раньше минуты — текстом «you can only request this
 * after N seconds». Всё это для человека одно: подождать.
 */
export function isRateLimited(
  error: { status?: number; code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  if (error.status === 429) return true;
  if (error.code && /^over_.*rate_limit$/.test(error.code)) return true;
  return /rate limit|only request this after/i.test(error.message ?? "");
}

/**
 * Почему ссылка из письма не сработала: `retry` — её не удалось проверить
 * (нет связи, сервер не ответил, слишком много попыток) и она ещё может быть
 * живой; `expired` — устарела, уже использована или повреждена.
 */
export function linkFailure(
  error: { name?: string; status?: number; code?: string; message?: string },
): "retry" | "expired" {
  if (isRateLimited(error)) return "retry";
  if (error.name === "AuthRetryableFetchError") return "retry";
  return error.status !== undefined && error.status >= 500 ? "retry" : "expired";
}

/**
 * Адрес ссылки из письма на нашем сайте с её параметрами: для экрана «Не удалось
 * проверить ссылку» и для кнопки повтора на нём. Пустые параметры не пишем.
 */
export function confirmLinkPath(
  path: "/auth/confirm" | "/auth/confirm-retry",
  params: { token_hash?: string | null; type?: string | null; next?: string | null },
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  const search = query.toString();
  return search ? `${path}?${search}` : path;
}

/**
 * Страница, которая объяснит, что делать с неработающей ссылкой из письма.
 * `null` — своей страницы нет, на вход.
 */
export function expiredLinkPath(type: string | null, next: string): string | null {
  if (type === "invite" || type === "magiclink") return "/set-password?error=expired";
  if (type === "recovery" || next.startsWith("/reset-password")) return "/reset-password?error=expired";
  if (type === "signup" || next.startsWith("/email-confirmed")) return "/email-confirmed?error=expired";
  return null;
}
