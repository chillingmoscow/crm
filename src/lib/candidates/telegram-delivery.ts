import type { TelegramApiResult } from "../integrations/telegram-response.ts";
import { TELEGRAM_UNREACHABLE, TelegramNetworkError } from "../integrations/telegram-transport.ts";

/**
 * Одна отправка сообщения из очереди кандидатов. Отметка `payload.telegram`
 * ставится до запроса и защищает от дубля: «started» остаётся только там, где
 * сообщение могло дойти (ответа нет или процесс упал). Если запрос точно не
 * ушёл или Telegram его отклонил, отметка снимается и следующий проход
 * пробует снова.
 */

/** Повторять самим нельзя: сообщение могло дойти. Решает человек. */
export class TelegramUnconfirmedError extends Error {
  constructor(message = "Отправка в Telegram не подтверждена. Проверьте чат перед повтором") {
    super(message);
    this.name = "TelegramUnconfirmedError";
  }
}

const NO_ANSWER = "Telegram не ответил, сообщение могло дойти. Проверьте чат перед повтором";

export async function deliverOnce(
  payload: Record<string, unknown>,
  persist: () => Promise<unknown>,
  send: () => Promise<TelegramApiResult<unknown>>,
): Promise<void> {
  if (payload.telegram === "done") return;
  if (payload.telegram === "started") throw new TelegramUnconfirmedError();
  payload.telegram = "started";
  await persist();

  const release = async (reason: string): Promise<never> => {
    delete payload.telegram;
    await persist();
    throw new Error(reason);
  };
  let result: TelegramApiResult<unknown>;
  try {
    result = await send();
  } catch (error) {
    if (error instanceof TelegramNetworkError && error.delivery === "not_sent")
      return release(TELEGRAM_UNREACHABLE);
    throw new TelegramUnconfirmedError(NO_ANSWER);
  }
  if (result.ok) {
    payload.telegram = "done";
    await persist();
    return;
  }
  if (result.uncertain) throw new TelegramUnconfirmedError(NO_ANSWER);
  return release(`Telegram отклонил сообщение: ${result.description}`);
}
