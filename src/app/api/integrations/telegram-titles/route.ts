import { NextResponse } from "next/server";
import { decryptSecret } from "@/lib/integrations/crypto";
import { checked, integrationScope } from "@/lib/integrations/settings";
import { telegramApi } from "@/lib/integrations/telegram-bot";
import { resolveChatTitles, type TitleRow } from "@/lib/integrations/telegram-titles";

export const dynamic = "force-dynamic";

/**
 * Названия чатов настроек Telegram. Отдельный запрос, а не server action:
 * действия выполняются по очереди, и ожидание Telegram задерживало «Сохранить».
 */
export async function GET() {
  let s: Awaited<ReturnType<typeof integrationScope>>;
  try { s = await integrationScope(); } catch { return NextResponse.json({ error: "forbidden" }, { status: 403 }); }

  const row = checked(await s.db.from<TitleRow & { secret: { encrypted: string; iv: string; tag: string } }>("organization_telegram_settings")
    .select("secret,default_chat_id,default_chat_title,candidate_chat_id,candidate_chat_title").eq("account_id", s.accountId).maybeSingle());
  if (!row) return NextResponse.json({ error: "not configured" }, { status: 404 });
  // Колонки чата штрафов может ещё не быть (код раньше миграции) — тогда без него.
  const fines = await s.db.from<{ fines_chat_id: string | null }>("organization_telegram_settings")
    .select("fines_chat_id").eq("account_id", s.accountId).maybeSingle();
  const finesChatId = fines.error ? null : fines.data?.fines_chat_id ?? null;

  const api = telegramApi(decryptSecret(row.secret));
  const titles = await resolveChatTitles(row, finesChatId, api.chatTitle);
  // Только если чат с тех пор не сменили.
  for (const { column, chatId, title } of titles.save) {
    const { error } = await s.db.from("organization_telegram_settings")
      .update({ [`${column}_chat_title`]: title }).eq("account_id", s.accountId).eq(`${column}_chat_id`, chatId);
    if (error) console.error("[telegram-titles] save:", error.message);
  }

  return NextResponse.json({
    default: { chatId: row.default_chat_id, title: titles.default },
    candidate: { chatId: row.candidate_chat_id, title: titles.candidate },
    fines: { chatId: finesChatId, title: titles.fines },
  });
}
