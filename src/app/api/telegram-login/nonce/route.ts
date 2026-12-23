import { NextResponse, type NextRequest } from "next/server";
import {
  isTelegramNonce,
  newTelegramNonce,
  TELEGRAM_NONCE_COOKIE,
  telegramNonceCookieOptions,
} from "@/lib/telegram-login/nonce";
import { crossSite } from "@/lib/workstation/same-origin";

/**
 * Одноразовое число для входа через Telegram: в cookie и в ответе. Неиспользованное
 * отдаём то же самое, иначе вторая вкладка сломала бы вход в первой.
 */
export async function POST(request: NextRequest) {
  if (crossSite(request)) return NextResponse.json({ error: "Запрос отклонён" }, { status: 403 });
  const issued = request.cookies.get(TELEGRAM_NONCE_COOKIE)?.value;
  const nonce = isTelegramNonce(issued) ? issued : newTelegramNonce();
  const response = NextResponse.json({ nonce }, { headers: { "Cache-Control": "no-store" } });
  response.cookies.set(TELEGRAM_NONCE_COOKIE, nonce, telegramNonceCookieOptions());
  return response;
}
