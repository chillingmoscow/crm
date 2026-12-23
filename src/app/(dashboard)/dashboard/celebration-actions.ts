"use server";

import { actionResult } from "@/lib/actions/result";
import { writeAuditEvent } from "@/lib/audit/write";
import { canSeeCelebrations, loadWeekCelebrations } from "@/lib/home/celebrations";
import { getHomeContext } from "@/lib/home/context";
import { GREETING_MAX, greetingConflict, lastGreeting, type GreetingAttempt } from "@/lib/home/greeting-card";
import type { Celebration } from "@/lib/home/today";
import { loadTelegramBot } from "@/lib/integrations/telegram-bot";
import { telegramMessageReceipt } from "@/lib/integrations/telegram-response";
import { TelegramNetworkError } from "@/lib/integrations/telegram-transport";
import { localTimestamp } from "@/lib/sales/time";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";

const ACTION_CODE = "staff.celebration.sent";

/**
 * Поздравление с главной. Чат — тот же «рабочий», куда уходят задачи дня и напоминания о
 * медкнижке, право отправить — то же, что у напоминания (`people.edit_staff`). Кого и с чем
 * поздравляем, сервер проверяет сам: человек из активного заведения и праздник сегодня.
 */
export type GreetingSetup = {
  /** `null` — отправить нельзя, остаётся «Скопировать текст». */
  chatTitle: string | null;
  /** Почему нельзя: нет права или не выбран чат. */
  blocked: "permission" | "chat" | null;
  /** Последняя сегодняшняя отправка, если этого человека уже поздравляли. */
  last: GreetingAttempt | null;
};

async function prepare(kind: Celebration["kind"], userId: string) {
  const ctx = await getHomeContext();
  if (!ctx) throw new Error("Выберите заведение");
  if (!canSeeCelebrations(ctx.permissions)) throw new Error("Нет права видеть праздники сотрудников");
  const week = await loadWeekCelebrations();
  const person = week?.items.find((c) => c.kind === kind && c.userId === userId && c.date === week.today);
  if (!person) throw new Error("Сегодня этого праздника нет. Обновите страницу");

  const db = asLooseDb(createAdminClient());
  const [bot, tasks, last] = await Promise.all([
    db.from<{ account_id: string }>("organization_telegram_settings").select("account_id")
      .eq("account_id", ctx.accountId).not("secret", "is", null).maybeSingle(),
    db.from<{ chat_id: string | null }>("schedule_task_settings").select("chat_id")
      .eq("account_id", ctx.accountId).eq("venue_id", ctx.venueId).maybeSingle(),
    db.from<{ created_at: string; details: { kind?: string; unconfirmed?: boolean } | null }[]>("audit_logs").select("created_at,details")
      .eq("account_id", ctx.accountId).eq("venue_id", ctx.venueId)
      .eq("action_code", ACTION_CODE).eq("entity_id", userId)
      .gte("created_at", new Date(localTimestamp(ctx.calendarDay, 0, ctx.timezone)).toISOString())
      .order("created_at", { ascending: false }),
  ]);
  if (bot.error || tasks.error || last.error) throw new Error("Не удалось подготовить поздравление");

  const canSend = ctx.permissions.has("people.edit_staff");
  const chatId = bot.data ? (tasks.data?.chat_id ?? null) : null;
  // Название чата — только тому, кто может в него отправить.
  const chat = canSend && chatId
    ? await db.from<{ title: string }>("telegram_chats").select("title")
        .eq("account_id", ctx.accountId).eq("chat_id", chatId).is("archived_at", null).maybeSingle()
    : null;
  if (chat?.error) throw new Error("Не удалось подготовить поздравление");
  const setup: GreetingSetup = {
    chatTitle: chat?.data?.title ?? null,
    blocked: !canSend ? "permission" : chat?.data ? null : "chat",
    last: lastGreeting(last.data ?? [], kind, ctx.timezone),
  };
  return { ctx, db, person, chatId, setup };
}

export async function prepareGreeting(kind: Celebration["kind"], userId: string) {
  return actionResult(async () => (await prepare(kind, userId)).setup, "Не удалось подготовить поздравление");
}

/**
 * Отправка — только по кнопке «Отправить в чат». `unconfirmed` — Telegram не ответил, и
 * сообщение могло дойти: окно больше не даёт отправить его второй раз, а запись в журнале
 * предупредит следующего. `seenAt` — последняя отправка, которую показало окно: появилась
 * новая — отказываем, чтобы два человека не поздравили дважды.
 */
export async function sendGreeting(kind: Celebration["kind"], userId: string, rawText: string, seenAt: string | null) {
  return actionResult(async (): Promise<{ unconfirmed: boolean }> => {
    const text = String(rawText ?? "").trim();
    if (!text) throw new Error("Напишите текст поздравления");
    if (text.length > GREETING_MAX) throw new Error(`Сократите текст до ${GREETING_MAX} знаков`);
    const { ctx, db, person, chatId, setup } = await prepare(kind, userId);
    if (setup.blocked === "permission") throw new Error("Нет права отправлять поздравления в чат");
    if (setup.blocked || !chatId) throw new Error("Рабочий чат не подключён. Скопируйте текст и отправьте сами");
    const conflict = greetingConflict(setup.last, seenAt);
    if (conflict) throw new Error(conflict);
    const bot = await loadTelegramBot(db, ctx.accountId);
    if (!bot) throw new Error("Подключите Telegram-бота в «Настройки → Интеграции»");

    const record = (unconfirmed: boolean) =>
      writeAuditEvent({
        accountId: ctx.accountId,
        venueId: ctx.venueId,
        userId: ctx.userId,
        actionCode: ACTION_CODE,
        entityType: "staff",
        entityId: userId,
        details: { name: person.name, kind, chat: setup.chatTitle, ...(unconfirmed ? { unconfirmed } : {}) },
      });

    let result: Awaited<ReturnType<typeof bot.sendMessage>>;
    try {
      result = await bot.sendMessage(chatId, text);
    } catch (error) {
      console.error("[home] greeting:", error instanceof Error ? error.message : error);
      if (error instanceof TelegramNetworkError && error.delivery === "not_sent")
        throw new Error("Не удалось связаться с Telegram, сообщение не отправлено. Повторите");
      await record(true);
      return { unconfirmed: true };
    }
    const receipt = telegramMessageReceipt(result);
    if (receipt.messageId === null) {
      if (receipt.uncertain) {
        await record(true);
        return { unconfirmed: true };
      }
      throw new Error("Бот не смог отправить сообщение. Проверьте, что он добавлен в чат");
    }

    await record(false);
    return { unconfirmed: false };
  }, "Не удалось отправить поздравление");
}
