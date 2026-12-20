"use server";

import { actionResult } from "@/lib/actions/result";
import { writeAuditEvent } from "@/lib/audit/write";
import { loadTelegramBot } from "@/lib/integrations/telegram-bot";
import { telegramMessageReceipt } from "@/lib/integrations/telegram-response";
import { TelegramNetworkError } from "@/lib/integrations/telegram-transport";
import { medbookReminder, medbookStatus } from "@/lib/people/medbook-status";
import { loadStaffMedicalStatuses } from "@/lib/people/medical-status-server";
import { dateInZone } from "@/lib/schedule/utils";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import {
  createClient,
  getCachedActiveAccountId,
  getCachedPermissionChecker,
  getCachedUser,
} from "@/lib/supabase/server";
import { getStaff } from "./actions";

const ACTION_CODE = "staff.medbook_reminder.sent";

type MedicalRules = {
  submission_fine: boolean;
  submission_amount: number;
  expiry_fine: boolean;
  expiry_amount: number;
};

/**
 * Всё для напоминания собирает сервер: из браузера приходит только, о ком
 * напомнить. Чат — тот же «рабочий», куда уходят задачи дня из графика.
 */
async function prepare(userId: string) {
  const [user, can, accountId, supabase] = await Promise.all([
    getCachedUser(),
    getCachedPermissionChecker(),
    getCachedActiveAccountId(),
    createClient(),
  ]);
  if (!user) throw new Error("Войдите в систему");
  if (!can("people.view_staff") || !can("people.view_staff_details") || !can("people.edit_staff"))
    throw new Error("Нет права напоминать сотрудникам");
  const venueId = (await supabase.rpc("get_active_venue_id")).data as string | null;
  if (!venueId || !accountId) throw new Error("Выберите заведение");

  const member = (await getStaff(venueId)).find((m) => m.user_id === userId);
  if (!member) throw new Error("Сотрудник не работает в этом заведении");

  const db = asLooseDb(createAdminClient());
  const [role, venue, statuses, settings, last, rules] = await Promise.all([
    db.from<{ requires_medical_book: boolean }>("roles")
      .select("requires_medical_book").eq("id", member.role_id).eq("venue_id", venueId).maybeSingle(),
    db.from<{ timezone: string | null }>("venues").select("timezone").eq("id", venueId).maybeSingle(),
    loadStaffMedicalStatuses(accountId, venueId),
    db.from<{ chat_id: string | null }>("schedule_task_settings")
      .select("chat_id").eq("account_id", accountId).eq("venue_id", venueId).maybeSingle(),
    db.from<{ created_at: string }[]>("audit_logs")
      .select("created_at").eq("account_id", accountId).eq("venue_id", venueId)
      .eq("action_code", ACTION_CODE).eq("entity_id", userId)
      .order("created_at", { ascending: false }).limit(1),
    db.from<{ config: { medical?: MedicalRules } }>("payroll_automation_settings")
      .select("config").eq("account_id", accountId).eq("venue_id", venueId).maybeSingle(),
  ]);
  if (role.error || venue.error || settings.error || last.error || rules.error)
    throw new Error("Не удалось подготовить напоминание");

  const timezone = venue.data?.timezone || "Europe/Moscow";
  const status = role.data?.requires_medical_book
    ? medbookStatus(member.medical_book_date, dateInZone(new Date(), timezone), statuses[userId])
    : null;
  if (!status) throw new Error("С медкнижкой уже всё в порядке — обновите страницу");

  const chatId = settings.data?.chat_id;
  if (!chatId)
    throw new Error("Выберите рабочий чат в настройках задач: «График» → «Задачи»");

  const name = [member.first_name, member.last_name].filter(Boolean).join(" ") || "Сотрудник";
  const chat = await db.from<{ title: string }>("telegram_chats")
    .select("title").eq("account_id", accountId).eq("chat_id", chatId).maybeSingle();
  const lastSentAt = last.data?.[0]?.created_at;
  const medical = rules.data?.config.medical;

  return {
    db,
    accountId,
    venueId,
    actorId: user.id,
    chatId,
    name,
    kind: status.kind,
    message: medbookReminder(status, name, member.telegram_id, {
      missing: medical?.submission_fine ? medical.submission_amount : null,
      expiry: medical?.expiry_fine ? medical.expiry_amount : null,
    }),
    chatTitle: chat.data?.title || `Чат ${chatId}`,
    lastSent: lastSentAt
      ? new Intl.DateTimeFormat("ru-RU", {
          timeZone: timezone,
          day: "numeric",
          month: "long",
          hour: "2-digit",
          minute: "2-digit",
        }).format(new Date(lastSentAt))
      : null,
  };
}

export async function previewMedbookReminder(userId: string) {
  return actionResult(async () => {
    const { message, chatTitle, lastSent } = await prepare(userId);
    return { text: message.text, chatTitle, lastSent };
  }, "Не удалось подготовить напоминание");
}

/** `shownText` только сверяется: в чат уходит текст, собранный сервером. */
export async function sendMedbookReminder(userId: string, shownText: string) {
  return actionResult(async () => {
    const { db, accountId, venueId, actorId, chatId, name, kind, message, chatTitle } =
      await prepare(userId);
    if (message.text !== shownText)
      throw new Error("Текст напоминания изменился. Нажмите на отметку ещё раз");
    const bot = await loadTelegramBot(db, accountId);
    if (!bot) throw new Error("Подключите Telegram-бота в «Настройки → Интеграции»");

    const unconfirmed = "Telegram не подтвердил отправку. Проверьте чат перед повтором";
    const result = await bot
      .sendMessage(chatId, message.html, undefined, { html: true })
      .catch((error: unknown) => {
        console.error("medbook reminder:", error instanceof Error ? error.message : error);
        const notSent = error instanceof TelegramNetworkError && error.delivery === "not_sent";
        throw new Error(
          notSent ? "Не удалось связаться с Telegram, сообщение не отправлено. Повторите" : unconfirmed,
        );
      });
    const receipt = telegramMessageReceipt(result);
    if (receipt.messageId === null)
      throw new Error(
        receipt.uncertain
          ? unconfirmed
          : "Бот не смог отправить сообщение. Проверьте, что он добавлен в чат",
      );

    await writeAuditEvent({
      accountId,
      venueId,
      userId: actorId,
      actionCode: ACTION_CODE,
      entityType: "staff",
      entityId: userId,
      details: { name, kind, chat: chatTitle },
    });
  }, "Не удалось отправить напоминание");
}
