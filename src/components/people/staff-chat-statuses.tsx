"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { UserMinus } from "lucide-react";
import { toast } from "sonner";
import { removeStaffFromChat } from "@/app/(dashboard)/people/staff/chat-invites-actions";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { unwrapAction } from "@/lib/actions/result";
import { chatStateLabel, type ChatStatus, type ChatSummary } from "@/lib/telegram-chats/summary";
import { cn } from "@/lib/utils";

export type StaffChatStatusesState = { statuses: ChatStatus[]; blocked: ChatSummary["blocked"] };

/** В чате человека не видно, осталась только ссылка. */
const onlyLink = (chat: ChatStatus) => !!chat.linkLeft && chat.state !== "member";

/**
 * «Контакты» в карточке сотрудника: где он состоит из рабочих чатов. Карточка
 * отдаёт список только тому, кто меняет сотрудников, поэтому «Убрать» — тут же.
 */
export function StaffChatStatuses({ userId, statuses, blocked }: StaffChatStatusesState & { userId: string }) {
  const router = useRouter();
  // Чат в окне держим сами: после удаления его строка может пропасть из списка, а окно с ошибкой — нет.
  const [target, setTarget] = useState<ChatStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async (chat: ChatStatus) => {
    setBusy(true);
    setError(null);
    try {
      const { linksLeft } = unwrapAction(await removeStaffFromChat(userId, chat.chatId));
      setOpen(false);
      // Telegram отказал отменить ссылку насовсем — об успехе ссылки не рапортуем.
      if (!linksLeft) toast.success(onlyLink(chat) ? `Ссылка в чат «${chat.title}» отменена` : `Убран из чата «${chat.title}»`);
      if (linksLeft)
        toast.warning("Telegram не дал отменить старые ссылки-приглашения: возможно, по ним ещё можно войти. Проверьте участников чата", { duration: 30000 });
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось убрать из чата");
      router.refresh();
    } finally {
      setBusy(false);
    }
  };

  if (blocked)
    return <p className="text-xs text-muted-foreground">Рабочие чаты: не проверить, нет Telegram ID</p>;
  return (
    <>
      {statuses.length ? (
        <ul aria-label="Рабочие чаты" className="divide-y rounded-md border px-3">
          {statuses.map((chat) => (
            <li key={chat.chatId} className="flex min-h-11 items-center gap-3 py-1 text-[13px]">
              <span className="min-w-0 flex-1 break-words">{chat.title}</span>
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
              {(chat.state === "member" || chat.linkLeft) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="touch-target shrink-0"
                  aria-label={onlyLink(chat) ? `Отменить ссылку в чат «${chat.title}»` : `Убрать из чата «${chat.title}»`}
                  onClick={() => {
                    setTarget(chat);
                    setError(null);
                    setOpen(true);
                  }}
                >
                  {onlyLink(chat) ? "Отменить ссылку" : "Убрать"}
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {target && (
        <ConfirmDialog
          icon={UserMinus}
          tone="destructive"
          open={open}
          onOpenChange={(next) => {
            if (!busy) setOpen(next);
          }}
          title={onlyLink(target) ? `Отменить ссылку в чат «${target.title}»?` : `Убрать из чата «${target.title}»?`}
          description={
            onlyLink(target)
              ? "Бот ещё раз отменит ссылку-приглашение, а если сотрудник успел по ней войти — уберёт его."
              : target.expected
                ? "Бот уберёт сотрудника из этого чата. Сам он вернуться не сможет — только по новому приглашению от управляющего."
                : "Бот уберёт сотрудника из этого чата. Сам он вернуться не сможет."
          }
          confirmLabel={onlyLink(target) ? "Отменить ссылку" : "Убрать из чата"}
          pendingLabel={onlyLink(target) ? "Отменяем…" : "Убираем…"}
          busy={busy}
          error={error}
          onConfirm={() => void remove(target)}
        />
      )}
    </>
  );
}
