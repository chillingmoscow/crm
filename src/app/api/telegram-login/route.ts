import { NextResponse, type NextRequest } from "next/server";
import { actionResult } from "@/lib/actions/result";
import { connectTelegram } from "@/lib/telegram-login/connect";
import { isTelegramSecret, TELEGRAM_SECRET_COOKIE, telegramNonce } from "@/lib/telegram-login/nonce";
import { crossSite } from "@/lib/workstation/same-origin";

/**
 * Завершение входа кнопкой «Подключить Telegram»: `{ token }` → `ActionResult`.
 * Почему маршрут, а не server action — в `connectTelegram`.
 */
export async function POST(request: NextRequest) {
  if (crossSite(request)) return NextResponse.json({ ok: false, error: "Запрос отклонён" }, { status: 403 });
  const result = await actionResult(async () => {
    const body = (await request.json()) as { token?: unknown } | null;
    const secret = request.cookies.get(TELEGRAM_SECRET_COOKIE)?.value;
    if (typeof body?.token !== "string" || !isTelegramSecret(secret))
      throw new Error("Вход устарел. Нажмите кнопку и войдите ещё раз");
    return connectTelegram(body.token, telegramNonce(secret));
  }, "Не удалось подключить Telegram. Попробуйте ещё раз");
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
