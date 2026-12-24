// Что уже разослано и что ещё в очереди: чистые правила карточки сотрудника.
import { MESSAGE_MARKER } from "./chat-invites-message.ts";

export type IssuedInvite = { chat_id: string; event_key: string; created_at: string };

/**
 * Последняя отправка бота в чат приглашений: когда и сколько в ней чатов.
 * Ссылки, которые сотрудник взял сам на странице «Рабочие чаты» (`self:`), не в счёт.
 */
export function sentByBot(rows: IssuedInvite[]): { sentAt: string | null; chats: number } {
  const sent = rows.filter((r) => r.chat_id !== MESSAGE_MARKER && !r.event_key.startsWith("self:"));
  const last = sent.reduce<IssuedInvite | null>((a, r) => (!a || Date.parse(r.created_at) > Date.parse(a.created_at) ? r : a), null);
  return { sentAt: last?.created_at ?? null, chats: sent.filter((r) => r.event_key === last?.event_key).length };
}

/** Незаконченные отправки: `all` — во все чаты должности, иначе — в какие именно. */
export type InviteQueue = "all" | string[];

export function inviteQueue(jobs: { payload: { chat_ids?: unknown } }[]): InviteQueue {
  const lists = jobs.map(({ payload }) => payload.chat_ids);
  return lists.every(Array.isArray) ? (lists.flat() as string[]) : "all";
}

/** Ссылка в этот чат и так придёт: общей отправкой или своей. */
export const isInviteQueued = (queue: InviteQueue, chatId: string) => queue === "all" || queue.includes(chatId);
