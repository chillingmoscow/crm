import { randomBytes } from "node:crypto";

/**
 * Одноразовое число входа: сервер кладёт его в cookie, закрытую от скриптов,
 * Telegram возвращает внутри подписанного токена. Токен, полученный в другом
 * браузере или уже использованный, с cookie не сойдётся.
 */
export const TELEGRAM_NONCE_COOKIE = "tg_login_nonce";
/** Дольше срока токена (10 минут): число берут при открытии страницы, а входят позже. */
export const TELEGRAM_NONCE_MAX_AGE = 12 * 60 * 60;

export const newTelegramNonce = () => randomBytes(32).toString("base64url");
export const isTelegramNonce = (value: string | undefined): value is string => /^[\w-]{43}$/.test(value ?? "");

export function telegramNonceCookieOptions(maxAge = TELEGRAM_NONCE_MAX_AGE) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/api/telegram-login",
    maxAge,
  };
}
