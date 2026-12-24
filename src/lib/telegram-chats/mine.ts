import "server-only";
import { cookies } from "next/headers";
import { readImpersonationStatus } from "@/lib/impersonation/session";
import { loadTelegramBot } from "@/lib/integrations/telegram-bot";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { getCachedActiveAccountId, getCachedUser, getCachedWorkstationState } from "@/lib/supabase/server";
import { WS_KEY_COOKIE } from "@/lib/workstation/cookie-names";
import {
  countAbsentExpected,
  createCooldown,
  createLinkLimit,
  createQueue,
  myChatLink,
  readMyChats,
  recheckNote,
  recheckOrder,
  type LinkResult,
  type MyChats,
} from "./mine-core";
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
/** Дольше кнопку не держим, даже если запрос к Telegram ещё идёт. */
const RECHECK_WAIT_MS = 10_000;
const recheckLimit = createCooldown(RECHECK_MS);
const linkLimit = createLinkLimit(60_000, 20);
/** Нажатия по одному чату — по очереди, чтобы не выдать две ссылки разом. */
const queue = createQueue();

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
  const [count, settings] = await Promise.all([
    countAbsentExpected(db, accountId, userId),
    db.from<{ secret: unknown }>("organization_telegram_settings").select("secret").eq("account_id", accountId).maybeSingle(),
  ]);
  if (settings.error) throw new Error(settings.error.message);
  return settings.data?.secret ? count : 0;
}

export async function getMyChatLink(chatId: string, fresh: boolean): Promise<LinkResult> {
  const { db, accountId, userId, readOnly } = await session();
  if (readOnly) throw new Error(readOnly);
  return queue(`${accountId}:${userId}:${chatId}`, async () => {
    const bot = await loadTelegramBot(db, accountId);
    if (!bot) throw new Error("Telegram в организации не настроен");
    return myChatLink(db, bot, { accountId, userId, chatId, fresh }, linkLimit);
  });
}

export async function recheckMyChats(): Promise<{ view: MyChatsView; note: string | null }> {
  const current = await session();
  if (current.readOnly) throw new Error(current.readOnly);
  const before = await view(current);
  if (!before.botReady || !before.telegramId || !before.chats.length) return { view: before, note: null };
  const wait = recheckLimit.take(current.userId);
  if (wait) return { view: before, note: `Только что проверяли. Повторить можно через ${wait} с` };

  try {
    const run = processChatChecks({
      accountId: current.accountId,
      personId: current.userId,
      force: true,
      chatIds: recheckOrder(before.chats),
      deadline: Date.now() + RECHECK_DEADLINE_MS,
    });
    run.catch((e) => console.error("[telegram-chats] recheck:", e instanceof Error ? e.message : "unknown"));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([run, new Promise<void>((done) => (timer = setTimeout(done, RECHECK_WAIT_MS)))]).finally(() => clearTimeout(timer));
  } catch (error) {
    recheckLimit.release(current.userId);
    throw error;
  }
  const after = await view(current);
  return { view: after, note: recheckNote(before.chats, after.chats) };
}
