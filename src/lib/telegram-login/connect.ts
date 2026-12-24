import "server-only";
import { cookies } from "next/headers";
import { writeAuditEvent } from "@/lib/audit/write";
import { readImpersonationStatus } from "@/lib/impersonation/session";
import { loadTelegramBot } from "@/lib/integrations/telegram-bot";
import { revokeStaffChatInvites } from "@/lib/people/chat-invites-revoke";
import { removeFromChatsJournaled } from "@/lib/people/termination-io";
import { recordBans } from "@/lib/telegram-chats/blocks";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb, type LooseDb } from "@/lib/supabase/loose";
import { getCachedActiveAccountId, getCachedUser, getCachedWorkstationState } from "@/lib/supabase/server";
import { WS_KEY_COOKIE } from "@/lib/workstation/cookie-names";
import { readTelegramToken } from "./keys";
import { planTelegramLink, relinkWarning, TELEGRAM_TAKEN } from "./link";
import { TELEGRAM_SECRET_COOKIE, telegramSecretCookieOptions } from "./nonce";
import { cleanUpOldAccount } from "./relink";
import type { LoginPage } from "./paths";
import { findTelegramLogin } from "./settings";
import { telegramHolders } from "./taken";

export type TelegramConnection = {
  telegramId: string;
  /** Аккаунт сменился: в чаты нужны новые приглашения. */
  switched: boolean;
  warning: string | null;
};

/**
 * «Подключить Telegram»: записывает вошедшему Telegram ID из токена, который
 * подписал Telegram; `page` — страница с кнопкой; `nonce` — хэш секрета из cookie этого браузера. Прежний аккаунт бот
 * сразу убирает из чатов и отзывает его ссылки; не вышло — подключение
 * остаётся, причина возвращается в `warning`.
 *
 * Зовётся маршрутом `/api/telegram-login`, а не server action: одноразовую
 * cookie надо стереть, а запись cookie из действия перерисовывает страницу —
 * мастер сотрудника при заполненном профиле ушёл бы на главную вместе с
 * несохранёнными полями.
 */
export async function connectTelegram(token: string, nonce: string, page: LoginPage | null): Promise<TelegramConnection> {
  // Сначала вход: он обновляет истёкшую сессию, и дальше все читают одну и ту же.
  const user = await getCachedUser();
  if (!user) throw new Error("Войдите в систему");
  const [accountId, station, impersonation, jar] = await Promise.all([
    getCachedActiveAccountId(),
    getCachedWorkstationState(),
    readImpersonationStatus(user.id),
    cookies(),
  ]);
  // Компьютер станции общий, вход по ПИНу слабее обычного: свой Telegram здесь не меняют.
  if (station.kind === "station" || jar.has(WS_KEY_COOKIE)) throw new Error("Подключите Telegram со своего телефона");
  if (station.kind === "error") throw new Error("Не удалось проверить вход. Попробуйте ещё раз");
  if (impersonation === "unknown") throw new Error("Не удалось проверить вход. Попробуйте ещё раз");
  if (impersonation === "active") throw new Error("В режиме просмотра за другого пользователя Telegram не подключают");

  const db = asLooseDb(createAdminClient());
  const login = await findTelegramLogin(db, user.id, accountId, page?.trial);
  if (!login) throw new Error("Вход через Telegram не настроен. Обратитесь к владельцу организации");
  const next = await readTelegramToken(token, { clientId: login.clientId, nonce });
  if (!next) throw new Error("Telegram не подтвердил вход. Нажмите кнопку и войдите ещё раз");
  // Число сработало — второй раз не примем. При несовпадении cookie не трогаем:
  // она могла быть выдана другой вкладке, где вход ещё идёт.
  jar.set(TELEGRAM_SECRET_COOKIE, "", telegramSecretCookieOptions(0));

  const profile = await db
    .from<{ telegram_id: string | null }>("profiles")
    .select("telegram_id")
    .eq("id", user.id)
    .maybeSingle();
  if (profile.error || !profile.data) throw new Error("Не удалось загрузить профиль. Попробуйте ещё раз");
  const stored = profile.data.telegram_id;
  const current = stored?.trim() || null;

  const holders = await telegramHolders(db, login.accountIds, [...new Set([next, ...(current ? [current] : [])])]);
  const plan = planTelegramLink({
    next,
    current,
    nextTakenBy: holders.get(next) ?? [],
    currentTakenBy: current ? (holders.get(current) ?? []) : [],
    userId: user.id,
    trial: page?.trial,
  });
  if ("error" in plan) throw new Error(plan.error);

  // Баны прежнего аккаунта — за сотрудника и до записи нового: после неё он уже мог бы взять ссылку.
  if (plan.write && current) await recordOldBans(db, login.accountIds, user.id, current);

  if (plan.write) {
    // Проверку «свободен» и запись база делает разом под блокировкой ID (536):
    // двое, подключающие один Telegram одновременно, не пройдут оба. Пишет поверх
    // прочитанного значения, иначе из чатов убрали бы не тот аккаунт.
    const written = await db.rpc("telegram_login_connect", {
      p_user_id: user.id,
      p_account_ids: login.accountIds,
      p_telegram_id: next,
      p_stored: stored,
    });
    if (written.error) {
      console.error("[telegram-login] connect:", written.error.message);
      throw new Error("Не удалось сохранить Telegram. Попробуйте ещё раз");
    }
    if (written.data === "taken") throw new Error(TELEGRAM_TAKEN);
    if (written.data !== "saved") throw new Error("Telegram только что изменился. Обновите страницу и повторите");
  }
  // Пишем и при том же ID: запись со страницы заслона подтверждает, что вход на
  // ней работает (условие переключателя «Требовать подключение Telegram»).
  await writeAuditEvent({
    accountId: login.accountId,
    userId: user.id,
    actionCode: "staff.telegram.connected",
    entityType: "staff",
    entityId: user.id,
    details: { before: current, after: next, client_id: login.clientId, page: page?.path ?? null },
  });

  const eventKey = `relink:${user.id}:${Date.now()}`;
  const switched = plan.write && current !== null;
  const cleanup = switched
    ? await cleanUpOldAccount({
        accountIds: login.accountIds,
        removeOld: plan.removeOld,
        revokeLinks: (id) => revokeLinks(db, id, user.id),
        removeFromChats: (id, telegramId) =>
          removeFromChatsJournaled(
            db,
            // Ссылки уже отозваны шагом выше.
            { accountId: id, userId: user.id, eventKey, telegramId, steps: { invite_links: true } },
            async () => undefined,
          ),
        onError: (error) => console.error("[telegram-login] old account:", error),
      })
    : { chatsFailed: false, linksFailed: false };
  return {
    telegramId: next,
    switched,
    warning: relinkWarning({ old: current, oldStays: plan.oldStays, ...cleanup }),
  };
}

/** Дольше подключение не держим: Telegram с сервера отвечает не всегда. */
const BANS_WAIT_MS = 8_000;

/** Сбой или молчание Telegram подключение не отменяют. */
async function recordOldBans(db: LooseDb, accountIds: string[], userId: string, telegramId: string) {
  const work = Promise.all(accountIds.map(async (accountId) => {
    const bot = await loadTelegramBot(db, accountId);
    if (bot) await recordBans(db, bot, accountId, userId, telegramId);
  })).catch((e) => console.error("[telegram-login] bans:", e instanceof Error ? e.message : "unknown"));
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise<void>((done) => (timer = setTimeout(done, BANS_WAIT_MS)))]).finally(() => clearTimeout(timer));
}

async function revokeLinks(db: LooseDb, accountId: string, userId: string) {
  // Бота отключили — отозвать нечем: выданные ссылки посчитаются неотозванными.
  const bot = (await loadTelegramBot(db, accountId)) ?? { revokeChatInviteLink: async () => ({ ok: false as const }) };
  return revokeStaffChatInvites(db, bot, accountId, userId);
}
