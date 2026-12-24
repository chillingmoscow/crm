"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Send, UserMinus } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TELEGRAM_ID_HINT } from "@/lib/people/telegram-id";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { unwrapAction } from "@/lib/actions/result";
import type { InviteQueue } from "@/lib/people/chat-invites-state";
import { countRu } from "@/lib/format/plural";
import { reissueStaffChatInvites, removeStaffFromChats } from "@/app/(dashboard)/people/staff/chat-invites-actions";

export type StaffChatInvitesState = {
  /** Когда бот прислал последние действующие ссылки; null — таких нет (взятые сотрудником самим не в счёт). */
  sentAt: string | null;
  /** Сколько чатов в последних ссылках. */
  chats: number;
  /** Отправки, которые ещё в очереди или выполняются. */
  queue: InviteQueue;
};

/**
 * Приглашения в Telegram-чаты должности: кнопки рядом с полем Telegram ID
 * (оно приходит в `children`) и состояние ссылок под ним. Ссылки
 * одноразовые: если сотрудник не успел вступить или ссылку открыл кто-то
 * другой, отсюда старые ссылки отзываются, а бот присылает новые в чат
 * приглашений — их пересылают сотруднику.
 */
export function StaffChatInvites({
  userId,
  name,
  state,
  timezone,
  telegramId = null,
  children,
}: {
  /** Поле Telegram ID. */
  children: ReactNode;
  userId: string;
  name: string;
  state: StaffChatInvitesState;
  timezone: string;
  /** Telegram ID из карточки — подсказка для «Убрать из чатов». */
  telegramId?: string | null;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeId, setRemoveId] = useState("");
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const remove = async () => {
    setRemoveBusy(true);
    setRemoveError(null);
    try {
      const { linksLeft, blocked } = unwrapAction(await removeStaffFromChats(userId, removeId));
      setRemoving(false);
      toast.success(blocked
        ? "Убран из чатов. Сам не вернётся — только по новому приглашению"
        : "Прежний аккаунт убран из чатов. Запрета на возвращение нет: в карточке другой Telegram ID");
      if (linksLeft)
        toast.warning("Telegram не дал отменить старые ссылки-приглашения: возможно, по ним ещё можно войти. Проверьте участников чатов", { duration: 30000 });
      router.refresh();
    } catch (e) {
      setRemoveError(e instanceof Error ? e.message : "Не удалось убрать из чатов");
    } finally {
      setRemoveBusy(false);
    }
  };
  const sent = state.sentAt
    ? new Intl.DateTimeFormat("ru-RU", {
        day: "numeric",
        month: "long",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: timezone,
      }).format(new Date(state.sentAt))
    : null;
  const queued = state.queue.length > 0;
  const status = queued
    ? "Бот готовит приглашения — они придут в чат приглашений в течение пары минут."
    : sent
      ? `Ссылки в ${countRu(state.chats, "чат", "чата", "чатов")} отправлены ${sent}. Каждая — на одно вступление.`
      : "Действующих приглашений от бота нет.";

  const reissue = async () => {
    setBusy(true);
    setError(null);
    try {
      const { revoked } = unwrapAction(await reissueStaffChatInvites(userId));
      setConfirming(false);
      toast.success(
        revoked
          ? "Старые ссылки отозваны, бот пришлёт новые в чат приглашений"
          : "Бот пришлёт приглашения в чат приглашений",
      );
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось отправить новые приглашения");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-2">
        <div className="min-w-[200px] flex-1">{children}</div>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setRemoveError(null);
            setRemoveId(telegramId ?? "");
            setRemoving(true);
          }}
        >
          <UserMinus />
          Убрать из чатов
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={queued}
          onClick={() => {
            setError(null);
            setConfirming(true);
          }}
        >
          <Send />
          {sent ? "Отправить новые" : "Пригласить в чаты"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{status}</p>
      <ConfirmDialog
        icon={UserMinus}
        tone="destructive"
        open={removing}
        onOpenChange={(open) => {
          if (!removeBusy) setRemoving(open);
        }}
        title="Убрать из чатов Telegram?"
        description={`Сотрудник: ${name}. Бот исключит этот аккаунт из всех чатов организации и отзовёт выданные ссылки. Если у сотрудника сменился Telegram, впишите прежний ID — после этого нажмите «Отправить новые», и приглашения придут для нового аккаунта.`}
        confirmLabel="Убрать из чатов"
        pendingLabel="Убираем…"
        busy={removeBusy}
        error={removeError}
        onConfirm={() => void remove()}
      >
        <div className="space-y-1.5">
          <Label htmlFor="remove-telegram-id">Telegram ID, который убрать</Label>
          <Input id="remove-telegram-id" inputMode="numeric" value={removeId} onChange={(e) => setRemoveId(e.target.value)} />
          <p className="text-xs text-muted-foreground">{TELEGRAM_ID_HINT}</p>
        </div>
      </ConfirmDialog>
      <ConfirmDialog
        icon={Send}
        open={confirming}
        onOpenChange={(open) => {
          if (!busy) setConfirming(open);
        }}
        title={sent ? "Отправить новые приглашения в чаты?" : "Пригласить в чаты Telegram?"}
        description={
          sent
            ? `Сотрудник: ${name}. Старые ссылки перестанут работать, бот пришлёт новые в чат приглашений — перешлите их сотруднику. В чаты, где он уже состоит, ссылок не будет.`
            : `Сотрудник: ${name}. Бот пришлёт ссылки в чаты должности в чат приглашений — перешлите их сотруднику.`
        }
        confirmLabel={sent ? "Отправить новые" : "Пригласить"}
        pendingLabel="Отправляем…"
        busy={busy}
        error={error}
        onConfirm={() => void reissue()}
      />
    </div>
  );
}
