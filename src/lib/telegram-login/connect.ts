import "server-only";
import { cookies } from "next/headers";
import { writeAuditEvent } from "@/lib/audit/write";
import { readActiveImpersonation } from "@/lib/impersonation/session";
import { removeFromChatsJournaled, type ChatRemovalJob } from "@/lib/people/termination-io";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb, type LooseDb } from "@/lib/supabase/loose";
import { getCachedActiveAccountId, getCachedUser, getCachedWorkstationState } from "@/lib/supabase/server";
import { WS_KEY_COOKIE } from "@/lib/workstation/cookie-names";
import { readTelegramToken } from "./keys";
import { planTelegramLink, relinkWarning, TELEGRAM_TAKEN } from "./link";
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
 * подписал Telegram; `nonce` — из cookie этого браузера. Прежний аккаунт бот
 * сразу убирает из чатов и отзывает его ссылки; не вышло — подключение
 * остаётся, причина возвращается в `warning`.
 *
 * Зовётся маршрутом `/api/telegram-login`, а не server action: одноразовую
 * cookie надо стереть, а запись cookie из действия перерисовывает страницу —
 * мастер сотрудника при заполненном профиле ушёл бы на главную вместе с
 * несохранёнными полями.
 */
export async function connectTelegram(token: string, nonce: string): Promise<TelegramConnection> {
  const [user, accountId, station, impersonation, jar] = await Promise.all([
    getCachedUser(),
    getCachedActiveAccountId(),
    getCachedWorkstationState(),
    readActiveImpersonation(),
    cookies(),
  ]);
  if (!user) throw new Error("Войдите в систему");
  // Компьютер станции общий, вход по ПИНу слабее обычного: свой Telegram здесь не меняют.
  if (station.kind === "station" || jar.has(WS_KEY_COOKIE)) throw new Error("Подключите Telegram со своего телефона");
  if (station.kind === "error") throw new Error("Не удалось проверить вход. Попробуйте ещё раз");
  if (impersonation) throw new Error("В режиме просмотра за другого пользователя Telegram не подключают");

  const db = asLooseDb(createAdminClient());
  const login = await findTelegramLogin(db, user.id, accountId);
  if (!login) throw new Error("Вход через Telegram не настроен. Обратитесь к владельцу организации");
  const next = await readTelegramToken(token, { clientId: login.clientId, nonce });
  if (!next) throw new Error("Telegram не подтвердил вход. Нажмите кнопку и войдите ещё раз");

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
  });
  if ("error" in plan) throw new Error(plan.error);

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
  // Пишем и при том же ID: запись подтверждает, что он получен кнопкой (это
  // условие переключателя «Требовать подключение Telegram»).
  await writeAuditEvent({
    accountId: login.accountId,
    userId: user.id,
    actionCode: "staff.telegram.connected",
    entityType: "staff",
    entityId: user.id,
    details: { before: current, after: next, client_id: login.clientId },
  });

  const removal = plan.removeOld
    ? await removeOldAccount(db, login.accountIds, user.id, plan.removeOld)
    : { chatsFailed: false, linksFailed: false };
  return {
    telegramId: next,
    switched: plan.write && current !== null,
    warning: relinkWarning({ old: current, oldStays: plan.oldStays, ...removal }),
  };
}

async function removeOldAccount(db: LooseDb, accountIds: string[], userId: string, telegramId: string) {
  const eventKey = `relink:${userId}:${Date.now()}`;
  let chatsFailed = false;
  let linksFailed = false;
  for (const accountId of accountIds) {
    const job: ChatRemovalJob = { accountId, userId, eventKey, telegramId, steps: {} };
    try {
      await removeFromChatsJournaled(db, job, async () => undefined);
    } catch (error) {
      console.error("[telegram-login] old account removal:", error);
      chatsFailed = true;
      // До отзыва ссылок не дошли или он сорвался — они тоже остались.
      if (!job.steps.invite_links) linksFailed = true;
    }
    if (job.linksNotRevoked) linksFailed = true;
  }
  return { chatsFailed, linksFailed };
}
