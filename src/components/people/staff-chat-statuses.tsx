import { chatStateLabel, type ChatStatus, type ChatSummary } from "@/lib/telegram-chats/summary";
import { cn } from "@/lib/utils";

export type StaffChatStatusesState = { statuses: ChatStatus[]; blocked: ChatSummary["blocked"] };

/** «Контакты» в карточке сотрудника: где он состоит из рабочих чатов. */
export function StaffChatStatuses({ statuses, blocked }: StaffChatStatusesState) {
  if (blocked)
    return <p className="text-xs text-muted-foreground">Рабочие чаты: не проверить, нет Telegram ID</p>;
  if (!statuses.length) return null;
  return (
    <ul aria-label="Рабочие чаты" className="divide-y rounded-md border px-3">
      {statuses.map((chat) => (
        <li key={chat.chatId} className="flex items-baseline justify-between gap-3 py-2 text-[13px]">
          <span className="min-w-0 break-words">{chat.title}</span>
          <span
            className={cn(
              "shrink-0",
              chat.state === "member" && chat.expected && "text-emerald-700 dark:text-emerald-400",
              (chat.state === "absent" || !chat.expected) && "text-amber-700 dark:text-amber-400",
              (chat.state === "unknown" || chat.state === "unchecked") && "text-muted-foreground",
            )}
          >
            {chatStateLabel(chat)}
          </span>
        </li>
      ))}
    </ul>
  );
}
