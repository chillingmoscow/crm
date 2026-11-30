/**
 * claim `session_id` из payload access-токена GoTrue.
 *
 * Подпись не проверяется: функция годится только для токена, который сервер
 * сам только что получил от GoTrue или подлинность которого уже подтвердил
 * `getUser()` / `getClaims()`. Решение о доступе по ней не принимают.
 */
export function sessionIdFromAccessToken(token: string | null | undefined): string | null {
  if (!token) return null;
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!claims || typeof claims !== "object") return null;
    const id = (claims as { session_id?: unknown }).session_id;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}
