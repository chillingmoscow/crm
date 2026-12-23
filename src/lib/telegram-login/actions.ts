"use server";

import { cookies } from "next/headers";
import { actionResult } from "@/lib/actions/result";
import { writeAuditEvent } from "@/lib/audit/write";
import { readActiveImpersonation } from "@/lib/impersonation/session";
import { removeFromChatsJournaled } from "@/lib/people/termination-io";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb, type LooseDb } from "@/lib/supabase/loose";
import { getCachedActiveAccountId, getCachedUser, getCachedWorkstationState } from "@/lib/supabase/server";
import { WS_KEY_COOKIE } from "@/lib/workstation/cookie-names";
import { readTelegramToken } from "./keys";
import { planTelegramLink } from "./link";
import { findTelegramLogin } from "./settings";
import { telegramHolders } from "./taken";

/**
 * «Подключить Telegram»: записывает вошедшему Telegram ID из токена, который
 * подписал Telegram. Прежний аккаунт бот сразу убирает из чатов и отзывает его
 * ссылки; не вышло — подключение остаётся, причина возвращается в `warning`.
 * Страницу не перерисовываем (`revalidatePath`): в открытой форме мастера или
 * профиля могут быть несохранённые поля.
 */
export async function connectTelegram(token: string) {
  return actionResult(() => connect(token), "Не удалось подключить Telegram. Попробуйте ещё раз");
}

async function connect(token: string): Promise<{ telegramId: string; warning: string | null }> {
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
  const next = await readTelegramToken(token, login.clientId);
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
    // Пишем поверх того значения, которое прочитали: иначе при двух подключениях
    // подряд из чатов убрали бы не тот аккаунт.
    const update = db.from<{ id: string }[]>("profiles").update({ telegram_id: next }).eq("id", user.id);
    const written = await (stored === null ? update.is("telegram_id", null) : update.eq("telegram_id", stored)).select("id");
    if (written.error) throw new Error("Не удалось сохранить Telegram. Попробуйте ещё раз");
    if (!written.data?.length) throw new Error("Telegram только что изменился. Обновите страницу и повторите");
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

  const warning = plan.removeOld ? await removeOldAccount(db, login.accountIds, user.id, plan.removeOld) : null;
  return { telegramId: next, warning };
}

async function removeOldAccount(db: LooseDb, accountIds: string[], userId: string, telegramId: string) {
  const eventKey = `relink:${userId}:${Date.now()}`;
  let failed = false;
  for (const accountId of accountIds) {
    try {
      await removeFromChatsJournaled(db, { accountId, userId, eventKey, telegramId, steps: {} }, async () => undefined);
    } catch (error) {
      console.error("[telegram-login] old account removal:", error);
      failed = true;
    }
  }
  return failed
    ? `Прежний аккаунт (ID ${telegramId}) убран не из всех рабочих чатов. Сообщите управляющему, чтобы он убрал его`
    : null;
}
