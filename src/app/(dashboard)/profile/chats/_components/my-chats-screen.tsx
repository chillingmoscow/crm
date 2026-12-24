"use client";

import Link from "next/link";
import { useState } from "react";
import { Check, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { ProfilePageFrame } from "@/components/shared/page-frame";
import { TablePageHeader } from "@/components/shared/table/table-page-header";
import { Button } from "@/components/ui/button";
import { actionErrorMessage, unwrapAction } from "@/lib/actions/result";
import { deploySafe } from "@/lib/deploy/client";
import type { MyChatsView } from "@/lib/telegram-chats/mine";
import type { MyChat } from "@/lib/telegram-chats/mine-core";
import {
  getMyChatLink as getMyChatLinkRaw,
  loadMyChats as loadMyChatsRaw,
  recheckMyChats as recheckMyChatsRaw,
} from "../actions";

const getMyChatLink = deploySafe(getMyChatLinkRaw);
const loadMyChats = deploySafe(loadMyChatsRaw);
const recheckMyChats = deploySafe(recheckMyChatsRaw);

const FAILED = "Не получилось. Проверьте интернет и попробуйте ещё раз";

export function MyChatsScreen({ initial, loginReady }: { initial: MyChatsView; loginReady: boolean }) {
  // Экран обновляет данные сам — ответами действий.
  const [view, setView] = useState(initial);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const usable = view.botReady && view.telegramId && view.chats.length > 0;

  const openChat = async (chatId: string, fresh: boolean) => {
    // Вкладку открываем прямо из нажатия: после ожидания браузер её заблокирует.
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    setBusy(chatId);
    let opened = false;
    try {
      const { url, member } = unwrapAction(await getMyChatLink(chatId, fresh));
      if (member) {
        toast.success("Вы уже в этом чате");
        await reload();
      } else if (url) {
        setLinks((prev) => ({ ...prev, [chatId]: url }));
        tab?.location.replace(url);
        opened = true;
      }
    } catch (e) {
      toast.error(actionErrorMessage(e, FAILED));
    } finally {
      // Пустую вкладку не оставляем.
      if (!opened) tab?.close();
      setBusy(null);
    }
  };

  const recheck = async () => {
    setBusy("recheck");
    setNote("");
    try {
      const result = unwrapAction(await recheckMyChats());
      setView(result.view);
      setNote(result.note ?? "Проверили");
    } catch (e) {
      toast.error(actionErrorMessage(e, FAILED));
    } finally {
      setBusy(null);
    }
  };

  const reload = async () => {
    try {
      setView(unwrapAction(await loadMyChats()));
    } catch (e) {
      toast.error(actionErrorMessage(e, FAILED));
    }
  };

  const explanation = !view.botReady
    ? "Telegram в организации пока не настроен, приглашать в чаты нечем."
    : !view.telegramId
      ? loginReady
        ? "В вашем профиле не подключён Telegram — без этого нельзя проверить, в каких вы чатах."
        : "В вашем профиле не указан Telegram ID — без него нельзя проверить, в каких вы чатах."
      : !view.chats.length
        ? "Для вашей должности рабочих чатов нет."
        : null;

  return (
    <ProfilePageFrame>
      <Breadcrumbs items={[{ label: "Профиль", href: "/profile" }, { label: "Рабочие чаты" }]} />
      <TablePageHeader title="Рабочие чаты" />

      {view.readOnly && <p className="text-sm text-muted-foreground">{view.readOnly}</p>}
      {explanation && (
        <p className="text-sm text-muted-foreground">
          {explanation}
          {view.botReady && loginReady && !view.telegramId && !view.readOnly && (
            <> <Link href="/profile" className="text-brand hover:underline">Открыть профиль</Link></>
          )}
        </p>
      )}

      {usable && (
        <section className="rounded-[14px] border bg-card p-5 flex flex-col gap-4">
          <ul className="divide-y">
            {view.chats.map((chat) => (
              <ChatItem
                key={chat.chatId}
                chat={chat}
                url={links[chat.chatId]}
                busy={busy === chat.chatId}
                disabled={busy !== null || view.readOnly !== null}
                onOpen={(fresh) => void openChat(chat.chatId, fresh)}
              />
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" onClick={() => void recheck()} disabled={busy !== null || view.readOnly !== null}>
              {busy === "recheck" ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
              {busy === "recheck" ? "Проверяем…" : "Проверить"}
            </Button>
            <p role="status" className="min-w-0 flex-1 text-xs text-muted-foreground">
              {note || "Вступили в чат — нажмите «Проверить»"}
            </p>
          </div>
        </section>
      )}

      {view.botReady && loginReady && view.telegramId && !view.readOnly && (
        <p className="text-sm text-muted-foreground">
          Это не ваш Telegram?{" "}
          <Link href="/profile" className="touch-target text-brand hover:underline">Подключить другой</Link>
        </p>
      )}
    </ProfilePageFrame>
  );
}

function ChatItem({ chat, url, busy, disabled, onOpen }: {
  chat: MyChat;
  url: string | undefined;
  busy: boolean;
  disabled: boolean;
  onOpen: (fresh: boolean) => void;
}) {
  const member = chat.status === "member";
  const removed = !member && chat.removed;
  return (
    <li className="flex flex-col gap-1.5 py-3 first:pt-0">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="break-words text-sm font-medium">{chat.title}</p>
          {removed && (
            <p className="text-xs text-muted-foreground">Вас убрали из чата. Вернуться можно по приглашению управляющего</p>
          )}
          {!member && !removed && chat.status !== "absent" && (
            <p className="text-xs text-muted-foreground">
              {chat.status === "unknown" ? "Не удалось проверить" : "Ещё не проверяли"}
            </p>
          )}
        </div>
        {member ? (
          <span className="flex shrink-0 items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400">
            <Check className="size-4" aria-hidden />
            вы в чате
          </span>
        ) : removed ? null : (
          <Button type="button" size="sm" className="shrink-0" disabled={disabled} onClick={() => onOpen(false)}>
            {busy && <Loader2 className="size-3.5 animate-spin" />}
            Вступить
          </Button>
        )}
      </div>
      {!member && !removed && url && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          <a href={url} target="_blank" rel="noopener noreferrer" className="touch-target inline-flex items-center gap-1 text-brand hover:underline">
            <ExternalLink className="size-3.5" aria-hidden />
            Открыть ссылку
          </a>
          <span className="text-muted-foreground">
            Не открывается?{" "}
            <button type="button" className="touch-target text-brand hover:underline disabled:opacity-50" disabled={disabled} onClick={() => onOpen(true)}>
              Получить новую
            </button>
          </span>
        </div>
      )}
    </li>
  );
}
