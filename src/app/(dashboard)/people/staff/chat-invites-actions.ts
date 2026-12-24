"use server";

import { revalidatePath } from "next/cache";
import { actionResult } from "@/lib/actions/result";
import { writeAuditEvent } from "@/lib/audit/write";
import { loadTelegramBot } from "@/lib/integrations/telegram-bot";
import { inviteQueue, isInviteQueued } from "@/lib/people/chat-invites-state";
import { queueStaffChatInvites } from "@/lib/people/chat-invites-queue";
import { revokeStaffChatInvites } from "@/lib/people/chat-invites-revoke";
import { InviteLinksPendingError, removeFromChatsJournaled } from "@/lib/people/termination-io";
import { readPersonChats } from "@/lib/telegram-chats/board";
import { blockRemovedPerson } from "@/lib/telegram-chats/blocks";
import { setIgnored } from "@/lib/telegram-chats/ignores";
import { removeFromOneChat } from "@/lib/telegram-chats/remove-from-chat";
import { chatStatuses } from "@/lib/telegram-chats/summary";
import { linkRevokeOutcome } from "@/lib/people/termination-telegram";
import { telegramIdError } from "@/lib/people/telegram-id";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import {
  createClient,
  getCachedActiveAccountId,
  getCachedPermissionChecker,
  getCachedUser,
} from "@/lib/supabase/server";

/** Общее начало обоих приглашений: право, сотрудник заведения, бот и незаконченные задания. */
async function inviteContext(userId: string) {
  const [user, can, accountId, supabase] = await Promise.all([
    getCachedUser(),
    getCachedPermissionChecker(),
    getCachedActiveAccountId(),
    createClient(),
  ]);
  if (!user) throw new Error("Войдите в систему");
  if (!can("people.edit_staff")) throw new Error("Нет права менять сотрудников");
  const venue = await supabase.rpc("get_active_venue_id");
  const venueId = venue.data as string | null;
  if (!venueId || !accountId) throw new Error("Выберите заведение");

  const db = asLooseDb(createAdminClient());
  const [member, profile] = await Promise.all([
    db
      .from<{ role_id: string | null }>("user_venue_roles")
      .select("role_id")
      .eq("user_id", userId)
      .eq("venue_id", venueId)
      .eq("status", "active")
      .maybeSingle(),
    db
      .from<{ first_name: string | null; last_name: string | null }>("profiles")
      .select("first_name,last_name")
      .eq("id", userId)
      .maybeSingle(),
  ]);
  if (member.error || profile.error) throw new Error("Не удалось загрузить сотрудника");
  if (!member.data) throw new Error("Сотрудник не работает в этом заведении");

  const bot = await loadTelegramBot(db, accountId);
  if (!bot?.invitesChatId)
    throw new Error("Подключите Telegram-бота и чат для приглашений в «Настройки → Интеграции»");

  const active = await db
    .from<{ payload: { chat_ids?: unknown } }[]>("candidate_jobs")
    .select("payload")
    .eq("account_id", accountId)
    .eq("kind", "chat_invites")
    .eq("payload->>user_id", userId)
    .in("state", ["pending", "working", "error"])
    // После 10 попыток задание больше не берут.
    .lt("attempts", 10);
  if (active.error) throw new Error("Не удалось проверить очередь приглашений");
  const name =
    [profile.data?.first_name, profile.data?.last_name].filter(Boolean).join(" ") || "Сотрудник";
  return { user, accountId, venueId, db, bot, name, roleId: member.data.role_id, jobs: active.data ?? [] };
}

const STILL_PREPARING = "Бот ещё готовит прежние приглашения — дождитесь их и повторите";

/**
 * «Отправить новые приглашения» в карточке сотрудника: старые ссылки в чаты
 * должности отзываются (по ним больше не вступить), бот присылает в чат
 * приглашений новые — тем же заданием, что при найме. Нужно, когда сотрудник
 * не успел вступить, ссылку открыл кто-то другой или он сменил аккаунт.
 */
export async function reissueStaffChatInvites(userId: string) {
  return actionResult(async () => {
    const { user, accountId, venueId, db, bot, name, roleId, jobs } = await inviteContext(userId);

    // Пока прежняя отправка в очереди, новую не ставим: она пришлёт ссылки
    // уже после отзыва. Задание найма к тому же не удаляем — страховка найма
    // создала бы его заново, и бот прислал бы второе сообщение.
    if (jobs.length) throw new Error(STILL_PREPARING);
    const { revoked, failed } = await revokeStaffChatInvites(db, bot, accountId, userId);
    const notQueued = await queueStaffChatInvites({
      venueId,
      userId,
      roleId,
      name,
      eventKey: `reissue:${userId}:${Date.now()}`,
    });
    if (notQueued) throw new Error("Не удалось поставить отправку приглашений. Попробуйте ещё раз");

    await writeAuditEvent({
      accountId,
      venueId,
      userId: user.id,
      actionCode: "staff.chat_invites.sent",
      entityType: "staff",
      entityId: userId,
      details: { revoked, not_revoked: failed },
    });
    revalidatePath(`/people/staff/${userId}`);
    return { revoked, failed };
  }, "Не удалось отправить новые приглашения");
}

/**
 * «Пригласить» у одного чата в карточке сотрудника: прежняя ссылка только этого
 * чата отзывается, бот присылает одну новую в чат приглашений. Запрет на
 * возвращение снимается тоже только с этого чата — при выполнении задания.
 * Скрытое расхождение по этому чату возвращается: управляющий увидит, если
 * человек так и не вступит. «Не следить за сотрудником» остаётся.
 */
export async function inviteStaffToChat(userId: string, chatId: string) {
  return actionResult(async () => {
    const { user, accountId, venueId, db, bot, name, roleId, jobs } = await inviteContext(userId);
    const data = await readPersonChats(db, accountId, userId);
    const chat = data && chatStatuses(data.person, data.chats, data.rows).find((c) => c.chatId === chatId && c.expected);
    if (!chat) throw new Error("Этого чата нет среди чатов должности сотрудника. Обновите страницу");
    if (isInviteQueued(inviteQueue(jobs), chatId)) throw new Error(STILL_PREPARING);

    // До отправки: сбой здесь не оставит отправленное приглашение под видом ошибки.
    if (await setIgnored(db, { accountId, personId: userId, chatId, by: user.id }, false))
      await writeAuditEvent({
        accountId,
        venueId,
        userId: user.id,
        actionCode: "staff.chats.shown",
        entityType: "staff",
        entityId: userId,
        details: { chat_id: chatId, chat: chat.title },
      });

    const links = await revokeStaffChatInvites(db, bot, accountId, userId, chatId);
    const { pending, left } = linkRevokeOutcome(links);
    const notQueued = await queueStaffChatInvites({
      venueId,
      userId,
      roleId,
      name,
      eventKey: `chat:${userId}:${chatId}:${Date.now()}`,
      chatIds: [chatId],
    });
    if (notQueued) throw new Error("Не удалось поставить отправку приглашения. Попробуйте ещё раз");

    await writeAuditEvent({
      accountId,
      venueId,
      userId: user.id,
      actionCode: "staff.chat_invites.sent",
      entityType: "staff",
      entityId: userId,
      details: { chat_id: chatId, chat: chat.title, revoked: links.revoked, not_revoked: links.kept },
    });
    revalidatePath(`/people/staff/${userId}`);
    // Уже мёртвые ссылки сюда не входят: только те, по которым ещё можно войти.
    return { linksLeft: pending || left > 0 };
  }, "Не удалось отправить приглашение");
}

/**
 * «Убрать из чатов» в карточке сотрудника: бот исключает указанный Telegram-аккаунт
 * из всех чатов организации и отзывает выданные ссылки. Нужен, когда у сотрудника сменился
 * Telegram: прежний ID вписывают вручную, потому что в карточке уже новый. Сам сотрудник
 * остаётся работать, на нового человека приглашения шлёт «Отправить новые».
 */
export async function removeStaffFromChats(userId: string, telegramId: string) {
  return actionResult(async () => {
    const [user, can, accountId] = await Promise.all([
      getCachedUser(),
      getCachedPermissionChecker(),
      getCachedActiveAccountId(),
    ]);
    if (!user) throw new Error("Войдите в систему");
    if (!can("people.edit_staff")) throw new Error("Нет права менять сотрудников");
    if (!accountId) throw new Error("Выберите заведение");
    const id = telegramId.trim();
    const bad = telegramIdError(id, true);
    if (bad) throw new Error(bad);

    const db = asLooseDb(createAdminClient());
    const member = await db
      .from<{ id: string }>("user_venue_roles")
      .select("id,venues!inner(account_id)")
      .eq("user_id", userId)
      .eq("venues.account_id", accountId)
      .limit(1)
      .maybeSingle();
    if (member.error || !member.data) throw new Error("Сотрудник не найден");

    // Каждое нажатие — своя запись в журнале: прежнее исключение не засчитывается новому.
    const steps: Record<string, boolean | number> = {};
    // Из чатов убран, а отзыв ссылки не подтверждён: исключение всё равно в журнал, повтор — после.
    let linksPending: Error | null = null;
    // Запрет — до исключения: пока бот убирает, сотрудник не должен взять новую ссылку.
    const blocked = await blockRemovedPerson(db, accountId, userId, id);
    try {
      await removeFromChatsJournaled(
        db,
        { accountId, userId, eventKey: `manual-remove:${userId}:${Date.now()}`, telegramId: id, steps },
        async () => undefined,
      );
    } catch (error) {
      if (!(error instanceof InviteLinksPendingError)) throw error;
      linksPending = error;
    }
    // Нет бота и чатов — исключать не из чего: не рапортуем об успехе, которого не было.
    if (steps.telegram_skipped)
      throw new Error("Подключите Telegram-бота и чаты в «Настройки → Интеграции»: убирать не из чего");
    await writeAuditEvent({
      accountId,
      userId: user.id,
      actionCode: "staff.chats.removed",
      entityType: "staff",
      entityId: userId,
      details: { telegram_id: id },
    });
    revalidatePath(`/people/staff/${userId}`);
    if (linksPending) throw linksPending;
    return { blocked, linksLeft: Number(steps.invite_links_left ?? 0) };
  }, "Не удалось убрать из чатов");
}

/**
 * «Убрать» у одного чата в карточке сотрудника: бот исключает нынешний Telegram
 * сотрудника из этого чата. Сам вернуться он не сможет, пока не пригласят снова.
 */
export async function removeStaffFromChat(userId: string, chatId: string) {
  return actionResult(async () => {
    const [user, can, accountId] = await Promise.all([
      getCachedUser(),
      getCachedPermissionChecker(),
      getCachedActiveAccountId(),
    ]);
    if (!user) throw new Error("Войдите в систему");
    if (!can("people.edit_staff")) throw new Error("Нет права менять сотрудников");
    if (!accountId) throw new Error("Выберите заведение");

    const db = asLooseDb(createAdminClient());
    const bot = await loadTelegramBot(db, accountId);
    if (!bot) throw new Error("Подключите Telegram-бота в «Настройки → Интеграции»");
    try {
      return await removeFromOneChat(db, bot, { accountId, userId, chatId }, ({ actionCode, byActor, details }) =>
        writeAuditEvent({
          accountId,
          userId: byActor ? user.id : null,
          actionCode,
          entityType: "staff",
          entityId: userId,
          details,
        }),
      );
    } finally {
      // И после отказа: запрет и ссылки уже могли измениться.
      revalidatePath(`/people/staff/${userId}`);
    }
  }, "Не удалось убрать из чата");
}
