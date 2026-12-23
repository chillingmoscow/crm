import "server-only";
import { cookies } from "next/headers";
import { readImpersonationStatus } from "@/lib/impersonation/session";
import { loadTelegramBot } from "@/lib/integrations/telegram-bot";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { getCachedActiveAccountId, getCachedUser, getCachedWorkstationState } from "@/lib/supabase/server";
import { WS_KEY_COOKIE } from "@/lib/workstation/cookie-names";
import { countToJoin, createCooldown, myChatLink, readMyChats, type MyChats } from "./mine-core";
import { processChatChecks } from "./worker";

// Всё здесь — только про вошедшего: id пользователя от клиента не принимается.

export type MyChatsView = MyChats & {
  /** Бот организации настроен. */
  botReady: boolean;
  /** Почему ссылку и проверку здесь не дают (станция, просмотр за другого), иначе `null`. */
  readOnly: string | null;
};

const RECHECK_MS = 30_000;
const RECHECK_DEADLINE_MS = 8_000;
const recheckWait = createCooldown(RECHECK_MS);
/** Двойное нажатие не должно выдать две ссылки: повтор ждёт первую. */
const issuing = new Map<string, Promise<string>>();

async function session() {
  const user = await getCachedUser();
  if (!user) throw new Error("Войдите в систему");
  const [accountId, station, impersonation, jar] = await Promise.all([
    getCachedActiveAccountId(),
    getCachedWorkstationState(),
    readImpersonationStatus(user.id),
    cookies(),
  ]);
  if (!accountId) throw new Error("Организация не выбрана");
  // Сомнение (сбой проверки) — тоже запрет: ссылка даёт доступ в рабочий чат.
  const readOnly =
    station.kind !== "none" || jar.has(WS_KEY_COOKIE)
      ? "Откройте эту страницу со своего телефона"
      : impersonation !== "none"
        ? "В режиме просмотра за другого пользователя ссылки и проверка недоступны"
        : null;
  return { userId: user.id, accountId, readOnly, db: asLooseDb(createAdminClient()) };
}

async function view({ db, accountId, userId, readOnly }: Awaited<ReturnType<typeof session>>): Promise<MyChatsView> {
  const [mine, bot] = await Promise.all([readMyChats(db, accountId, userId), loadTelegramBot(db, accountId)]);
  return { ...mine, botReady: !!bot, readOnly };
}

export async function loadMyChats(): Promise<MyChatsView> {
  return view(await session());
}

/** Для главной: сколько чатов осталось. Без бота или Telegram ID — ноль. */
export async function countMyChatsToJoin(accountId: string, userId: string): Promise<number> {
  const db = asLooseDb(createAdminClient());
  const settings = await db
    .from<{ secret: unknown }>("organization_telegram_settings")
    .select("secret")
    .eq("account_id", accountId)
    .maybeSingle();
  if (settings.error) throw new Error(settings.error.message);
  if (!settings.data?.secret) return 0;
  const mine = await readMyChats(db, accountId, userId);
  return mine.telegramId ? countToJoin(mine.chats) : 0;
}

export async function getMyChatLink(chatId: string, fresh: boolean): Promise<string> {
  const { db, accountId, userId, readOnly } = await session();
  if (readOnly) throw new Error(readOnly);
  const key = `${accountId}:${userId}:${chatId}`;
  const running = issuing.get(key);
  if (running) return running;
  const task = (async () => {
    const bot = await loadTelegramBot(db, accountId);
    if (!bot) throw new Error("Telegram в организации не настроен");
    return myChatLink(db, bot, { accountId, userId, chatId, fresh });
  })().finally(() => issuing.delete(key));
  issuing.set(key, task);
  return task;
}

export async function recheckMyChats(): Promise<{ view: MyChatsView; note: string | null }> {
  const current = await session();
  if (current.readOnly) throw new Error(current.readOnly);
  const before = await view(current);
  if (!before.botReady || !before.telegramId || !before.chats.length) return { view: before, note: null };
  const wait = recheckWait(current.userId);
  if (wait) return { view: before, note: `Только что проверяли. Повторить можно через ${wait} с` };

  await processChatChecks({
    accountId: current.accountId,
    personId: current.userId,
    force: true,
    deadline: Date.now() + RECHECK_DEADLINE_MS,
  });
  const after = await view(current);
  const was = new Map(before.chats.map((c) => [c.chatId, c.checkedAt]));
  const skipped = after.chats.some((c) => !c.checkedAt || c.checkedAt === was.get(c.chatId));
  return { view: after, note: skipped ? "Успели проверить не все чаты. Нажмите ещё раз через полминуты" : null };
}
