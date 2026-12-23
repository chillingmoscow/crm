import { NextResponse, type NextRequest } from "next/server";
import {
  isTelegramSecret,
  newTelegramSecret,
  TELEGRAM_SECRET_COOKIE,
  telegramNonce,
  telegramSecretCookieOptions,
} from "@/lib/telegram-login/nonce";
import { crossSite } from "@/lib/workstation/same-origin";

/**
 * Одноразовое число для входа через Telegram: секрет в cookie, его хэш в ответе.
 * Неиспользованное отдаём то же самое, иначе вторая вкладка сломала бы вход в первой.
 */
export async function POST(request: NextRequest) {
  if (crossSite(request)) return NextResponse.json({ error: "Запрос отклонён" }, { status: 403 });
  const issued = request.cookies.get(TELEGRAM_SECRET_COOKIE)?.value;
  const secret = isTelegramSecret(issued) ? issued : newTelegramSecret();
  const response = NextResponse.json({ nonce: telegramNonce(secret) }, { headers: { "Cache-Control": "no-store" } });
  response.cookies.set(TELEGRAM_SECRET_COOKIE, secret, telegramSecretCookieOptions());
  return response;
}
