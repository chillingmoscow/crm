// Pure builder for the chat-invitations message (no I/O, testable).

export type InviteLink = { title: string; url: string };
export type InviteMessage = { text: string; buttons?: Array<Array<{ text: string; url: string }>> };

/** Journal chat_id of the marker row meaning "the invitations message was sent". */
export const MESSAGE_MARKER = "*message*";

/** Shown when the bot could not lift chat bans: the employee card has no Telegram ID. */
export const NO_UNBAN_HINT =
  "Telegram ID в карточке не указан. Если ссылка пишет, что срок действия истёк, сотрудник заблокирован в чате: укажите Telegram ID и отправьте приглашения заново — бот снимет блокировку.";

export function buildInviteMessage(
  name: string,
  roleName: string | null,
  links: InviteLink[],
  failedChats: string[] = [],
  { unbanned = true, skipped = [], already = [], closed = [] }:
    { unbanned?: boolean; skipped?: string[]; already?: string[]; closed?: string[] } = {},
): InviteMessage {
  const position = roleName?.trim() || "без должности";
  const notes = [
    failedChats.length ? `\nНе удалось создать приглашение: ${failedChats.join(", ")}` : "",
    already.length ? `\nУже состоит: ${already.join(", ")}` : "",
    closed.length ? `\nНе приглашён — чат в архиве или приглашения в него выключены: ${closed.join(", ")}` : "",
    skipped.length
      ? `\nНе приглашён — убран из чата позже этого приглашения: ${skipped.join(", ")}. Чтобы вернуть, отправьте приглашения заново.`
      : "",
  ].join("");
  if (!links.length) {
    if (!notes) return { text: `Для должности ${position} нет чатов с приглашениями (${name})` };
    if (already.length && !failedChats.length && !closed.length && !skipped.length)
      return {
        text: already.length === 1
          ? `${name} (${position}) уже состоит в чате «${already[0]}», приглашение не нужно.`
          : `${name} (${position}) уже состоит в этих чатах, приглашения не нужны: ${already.join(", ")}.`,
      };
    return { text: `Приглашения для ${name} (${position}).${notes}` };
  }
  return {
    text: `Приглашения для ${name} (${position}). Перешлите сотруднику; Telegram даёт вступать в 2–3 чата в минуту.${notes}${unbanned ? "" : `\n\n${NO_UNBAN_HINT}`}`,
    buttons: links.map(l => [{ text: l.title, url: l.url }]),
  };
}
