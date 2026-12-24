"use server";

import { actionResult } from "@/lib/actions/result";
import * as mine from "@/lib/telegram-chats/mine";

export async function loadMyChats() {
  return actionResult(() => mine.loadMyChats(), "Не удалось загрузить чаты. Обновите страницу");
}

export async function getMyChatLink(chatId: string, fresh: boolean) {
  return actionResult(
    () => mine.getMyChatLink(String(chatId), fresh === true),
    "Telegram не дал ссылку. Попробуйте ещё раз или сообщите управляющему",
  );
}

export async function recheckMyChats() {
  return actionResult(() => mine.recheckMyChats(), "Не удалось проверить. Попробуйте ещё раз");
}
