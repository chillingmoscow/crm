import { NextResponse, type NextRequest } from "next/server";
import { actionResult } from "@/lib/actions/result";
import { connectTelegram } from "@/lib/telegram-login/connect";
import { isTelegramNonce, TELEGRAM_NONCE_COOKIE, telegramNonceCookieOptions } from "@/lib/telegram-login/nonce";
import { crossSite } from "@/lib/workstation/same-origin";

/**
 * Завершение входа кнопкой «Подключить Telegram»: `{ token }` → `ActionResult`.
 * Число из cookie годится на одну попытку, удачную или нет: ответ его стирает.
 * Почему маршрут, а не server action — в `connectTelegram`.
 */
export async function POST(request: NextRequest) {
  if (crossSite(request)) return NextResponse.json({ ok: false, error: "Запрос отклонён" }, { status: 403 });
  const result = await actionResult(async () => {
    const body = (await request.json()) as { token?: unknown } | null;
    const nonce = request.cookies.get(TELEGRAM_NONCE_COOKIE)?.value;
    if (typeof body?.token !== "string" || !isTelegramNonce(nonce))
      throw new Error("Вход устарел. Нажмите кнопку и войдите ещё раз");
    return connectTelegram(body.token, nonce);
  }, "Не удалось подключить Telegram. Попробуйте ещё раз");
  const response = NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  response.cookies.set(TELEGRAM_NONCE_COOKIE, "", telegramNonceCookieOptions(0));
  return response;
}
