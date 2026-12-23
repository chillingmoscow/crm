import { createHash, randomBytes } from "node:crypto";

/**
 * Одноразовое число входа. В cookie, закрытой от скриптов, лежит случайный
 * секрет, браузер и Telegram видят только его sha256 (`nonce`). Прочитав число в
 * чужом токене, cookie под него не подделать; токен из другого браузера или уже
 * использованный с cookie не сойдётся.
 */
export const TELEGRAM_SECRET_COOKIE = "tg_login_secret";
/** Дольше срока токена (10 минут): число берут при открытии страницы, а входят позже. */
const MAX_AGE = 12 * 60 * 60;

export const newTelegramSecret = () => randomBytes(32).toString("base64url");
export const isTelegramSecret = (value: string | undefined): value is string => /^[\w-]{43}$/.test(value ?? "");
export const telegramNonce = (secret: string) => createHash("sha256").update(secret).digest("base64url");

export function telegramSecretCookieOptions(maxAge = MAX_AGE) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/api/telegram-login",
    maxAge,
  };
}
