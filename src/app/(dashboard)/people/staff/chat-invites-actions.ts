"use server";

import { revalidatePath } from "next/cache";
import { actionResult } from "@/lib/actions/result";
import { writeAuditEvent } from "@/lib/audit/write";
import { loadTelegramBot } from "@/lib/integrations/telegram-bot";
import { queueStaffChatInvites } from "@/lib/people/chat-invites-queue";
import { revokeStaffChatInvites } from "@/lib/people/chat-invites-revoke";
import { InviteLinksPendingError, removeChats, removeFromChatsJournaled } from "@/lib/people/termination-io";
import { isProtectedMember, linkRevokeOutcome, NOT_UNBANNED, removalErrorText } from "@/lib/people/termination-telegram";
import { blockChat, blockRemovedPerson, unblockChat } from "@/lib/telegram-chats/blocks";
import { checkableTelegramId } from "@/lib/telegram-chats/check";
import { telegramIdError } from "@/lib/people/telegram-id";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import {
  createClient,
  getCachedActiveAccountId,
  getCachedPermissionChecker,
  getCachedUser,
} from "@/lib/supabase/server";

/**
 * «Отправить новые приглашения» в карточке сотрудника: старые ссылки в чаты
 * должности отзываются (по ним больше не вступить), бот присылает в чат
 * приглашений новые — тем же заданием, что при найме. Нужно, когда сотрудник
 * не успел вступить, ссылку открыл кто-то другой или он сменил аккаунт.
 */
export async function reissueStaffChatInvites(userId: string) {
  return actionResult(async () => {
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

    // Пока прежняя отправка в очереди, новую не ставим: она пришлёт ссылки
    // уже после отзыва. Задание найма к тому же не удаляем — страховка найма
    // создала бы его заново, и бот прислал бы второе сообщение.
    const active = await db
      .from<{ id: string }[]>("candidate_jobs")
      .select("id")
      .eq("account_id", accountId)
      .eq("kind", "chat_invites")
      .eq("payload->>user_id", userId)
      .in("state", ["pending", "working", "error"])
      .lt("attempts", 10)
      .limit(1);
    if (active.error) throw new Error("Не удалось проверить очередь приглашений");
    if (active.data?.length)
      throw new Error("Бот ещё готовит прежние приглашения — дождитесь их и повторите");
    const { revoked, failed } = await revokeStaffChatInvites(db, bot, accountId, userId);
    const name =
      [profile.data?.first_name, profile.data?.last_name].filter(Boolean).join(" ") || "Сотрудник";
    const notQueued = await queueStaffChatInvites({
      venueId,
      userId,
      roleId: member.data.role_id,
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
    const [member, chat, profile] = await Promise.all([
      db
        .from<{ id: string }>("user_venue_roles")
        .select("id,venues!inner(account_id)")
        .eq("user_id", userId)
        .eq("venues.account_id", accountId)
        .limit(1)
        .maybeSingle(),
      db
        .from<{ chat_id: string; title: string }>("telegram_chats")
        .select("chat_id,title")
        .eq("account_id", accountId)
        .eq("chat_id", chatId)
        .is("archived_at", null)
        .maybeSingle(),
      db.from<{ telegram_id: string | null }>("profiles").select("telegram_id").eq("id", userId).maybeSingle(),
    ]);
    if (member.error || !member.data) throw new Error("Сотрудник не найден");
    if (chat.error || !chat.data) throw new Error("Чат не найден");
    if (profile.error) throw new Error("Не удалось загрузить сотрудника");
    const telegramId = checkableTelegramId(profile.data?.telegram_id ?? null);
    if (!telegramId) throw new Error("В карточке нет Telegram ID: убирать некого");
    const bot = await loadTelegramBot(db, accountId);
    if (!bot) throw new Error("Подключите Telegram-бота в «Настройки → Интеграции»");
    const title = chat.data.title || chatId;

    // Прошлое нажатие забанило, а разбанить не смогло: повтор должен это доделать,
    // а не принять наш же бан за «уже не состоит».
    const last = await db
      .from<{ chat_id: string; result: string; detail: string | null }[]>("staff_telegram_actions")
      .select("chat_id,result,detail")
      .eq("account_id", accountId)
      .eq("user_id", userId)
      .eq("chat_id", chatId)
      .eq("kind", "remove")
      .order("created_at", { ascending: false })
      .limit(1);
    if (last.error) throw new Error(last.error.message);

    // Запрет — до исключения: пока бот убирает, сотрудник не должен взять новую ссылку.
    const blockedAt = await blockChat(db, accountId, userId, chatId);
    const links = linkRevokeOutcome(await revokeStaffChatInvites(db, bot, accountId, userId, chatId));
    if (links.left)
      await writeAuditEvent({
        accountId,
        userId: null,
        actionCode: "staff.chat_invites.not_revoked",
        entityType: "staff",
        entityId: userId,
        details: { count: links.left },
      });

    const [outcome] = await removeChats(
      db,
      { accountId, userId, eventKey: `manual-remove:${userId}:${Date.now()}`, telegramId, steps: {} },
      bot,
      {
        chats: [{ chat_id: chatId, title }],
        previous: (last.data ?? []).filter((row) => row.detail === NOT_UNBANNED),
      },
    );
    if (outcome.result !== "removed" && outcome.result !== "absent") {
      // Владелец и администраторы остаются в чате по правилам Telegram — запрет ни к чему.
      if (isProtectedMember(outcome.detail)) await unblockChat(db, accountId, userId, chatId, blockedAt);
      throw new Error(removalErrorText(outcome.detail));
    }

    await writeAuditEvent({
      accountId,
      userId: user.id,
      actionCode: "staff.chats.removed",
      entityType: "staff",
      entityId: userId,
      details: { telegram_id: telegramId, chat_id: chatId, chat: title },
    });
    revalidatePath(`/people/staff/${userId}`);
    if (links.pending)
      throw new Error("Из чата убран, но отмену ссылки-приглашения Telegram не подтвердил. Повторите");
    return { linksLeft: links.left };
  }, "Не удалось убрать из чата");
}
