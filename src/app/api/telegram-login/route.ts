import { NextResponse, type NextRequest } from "next/server";
import { actionResult } from "@/lib/actions/result";
import { connectTelegram } from "@/lib/telegram-login/connect";
import { isTelegramSecret, TELEGRAM_SECRET_COOKIE, telegramNonce } from "@/lib/telegram-login/nonce";
import { loginPage } from "@/lib/telegram-login/paths";
import { crossSite } from "@/lib/workstation/same-origin";

/**
 * Завершение входа кнопкой «Подключить Telegram»: `{ token, page }` → `ActionResult`.
 * Почему маршрут, а не server action — в `connectTelegram`.
 */
export async function POST(request: NextRequest) {
  if (crossSite(request)) return NextResponse.json({ ok: false, error: "Запрос отклонён" }, { status: 403 });
  const result = await actionResult(async () => {
    const body = (await request.json()) as { token?: unknown; page?: unknown } | null;
    const secret = request.cookies.get(TELEGRAM_SECRET_COOKIE)?.value;
    if (typeof body?.token !== "string" || !isTelegramSecret(secret))
      throw new Error("Вход устарел. Нажмите кнопку и войдите ещё раз");
    return connectTelegram(body.token, telegramNonce(secret), loginPage(request.headers.get("referer"), body.page));
  }, "Не удалось подключить Telegram. Попробуйте ещё раз");
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
