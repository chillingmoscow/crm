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

/** Незаконченное задание, которое и так пришлёт ссылку в этот чат: общее или на него же. */
export function invitesInProgress(jobs: { payload: { chat_ids?: unknown } }[], chatId: string): boolean {
  return jobs.some(({ payload }) => !Array.isArray(payload.chat_ids) || payload.chat_ids.includes(chatId));
}
