"use client";

import { useEffect, useRef, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { randomUuid } from "@/lib/hall/uuid";
import { useConfirm } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { personInitials } from "@/lib/format/initials";
import { cn } from "@/lib/utils";
import type { GuestFriend, GuestNote } from "@/lib/guests/types";

/** Мини-фото знакомого (или инициалы на сером): в чипе и в поиске. */
export function FriendAvatar({ friend, className }: { friend: GuestFriend; className?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted-foreground/15 text-[10px] font-medium text-muted-foreground",
        className,
      )}
    >
      {friend.photoUrl && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element -- приватное фото через /api/media, с кэшем браузера
        <img src={friend.photoUrl} alt="" className="size-full object-cover" onError={() => setFailed(true)} />
      ) : (
        personInitials(friend.name)
      )}
    </span>
  );
}

/**
 * Заметки сотрудников о госте и знакомые гостя — общие блоки карточки гостя («Гости»,
 * «Резервы») и карточки резерва. Действия передаёт вызывающий: он знает, как
 * перечитать данные после записи (CLAUDE.md, запись адреса во время действия).
 */

const DAY_MONTH = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("ru-RU", { day: "numeric", month: "long", timeZone: "UTC" });
const WHEN = (iso: string) =>
  new Date(iso).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Лента заметок: текст, автор и время, визит (если из резерва); удалить — автор или владелец. */
export function GuestNotesFeed({ notes, onDelete, empty }: {
  notes: GuestNote[];
  onDelete?: (note: GuestNote) => Promise<void>;
  /** Текст, когда заметок нет; не задан — ничего не показываем. */
  empty?: string;
}) {
  const { confirm, dialog } = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  if (notes.length === 0) return empty ? <p className="text-sm text-muted-foreground">{empty}</p> : null;
  return (
    <>
      <ul className="flex flex-col gap-2">
        {notes.map((n) => (
          <li key={n.id} className="group flex items-start gap-2 rounded-lg border bg-muted/30 px-3 py-2.5">
            <div className="min-w-0 flex-1 space-y-1">
              <p className="whitespace-pre-wrap break-words text-sm">{n.body}</p>
              <p className="text-xs text-muted-foreground">
                {n.author} · {WHEN(n.createdAt)}
                {n.reservationDate ? ` · визит ${DAY_MONTH(n.reservationDate)}` : ""}
              </p>
            </div>
            {n.canDelete && onDelete && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="-my-1 shrink-0 text-muted-foreground"
                aria-label="Удалить заметку"
                data-tip="Удалить заметку"
                disabled={busy === n.id}
                onClick={async () => {
                  const ok = await confirm({
                    title: "Удалить заметку?",
                    description: n.body.length > 120 ? `${n.body.slice(0, 120)}…` : n.body,
                    confirmLabel: "Удалить заметку",
                    destructive: true,
                  });
                  if (!ok) return;
                  setBusy(n.id);
                  try {
                    await onDelete(n);
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                <Trash2 />
              </Button>
            )}
          </li>
        ))}
      </ul>
      {dialog}
    </>
  );
}

/** Поле новой заметки и кнопка «Добавить заметку». */
export function GuestNoteComposer({ onSubmit, placeholder }: {
  /** `id` — один на введённый текст: повтор после обрыва не заводит вторую заметку. */
  onSubmit: (body: string, id: string) => Promise<boolean>;
  placeholder?: string;
}) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const sent = useRef<{ body: string; id: string } | null>(null);
  const submit = async () => {
    const text = body.trim();
    if (!text || busy) return;
    if (sent.current?.body !== text) sent.current = { body: text, id: randomUuid() };
    setBusy(true);
    try {
      if (await onSubmit(text, sent.current.id)) {
        sent.current = null;
        setBody("");
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <Textarea
        rows={2}
        maxLength={1000}
        value={body}
        placeholder={placeholder ?? "Например: шумели, просили потише; любят угловой диван"}
        aria-label="Новая заметка о госте"
        disabled={busy}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      <div className="flex justify-end">
        <Button type="button" variant="outline" size="sm" disabled={!body.trim()} status={busy ? "pending" : undefined} onClick={() => void submit()}>
          Добавить заметку
        </Button>
      </div>
    </div>
  );
}

/**
 * Поиск гостя по имени (или телефону — с правом на подробности) — список под полем,
 * общий для «Знакомых» и «Объединить с другим гостем». Пауза 250 мс и счётчик
 * запросов, как поиск гостя в «Разместить»: поздний ответ не перетирает свежий, и не
 * каждая буква идёт в базу. `exclude` — кого не показывать (сам гость, уже выбранные).
 */
export function GuestSearch({ find, exclude, onSelect, className }: {
  find: (query: string) => Promise<GuestFriend[]>;
  exclude?: (guest: GuestFriend) => boolean;
  onSelect: (guest: GuestFriend) => void;
  className?: string;
}) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<GuestFriend[]>([]);
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const search = (q: string) => {
    setQuery(q);
    if (timer.current) clearTimeout(timer.current);
    const n = ++seq.current;
    if (q.trim().length < 2) return setHits([]);
    timer.current = setTimeout(async () => {
      try {
        const found = await find(q);
        if (n === seq.current) setHits(exclude ? found.filter((g) => !exclude(g)) : found);
      } catch {
        if (n === seq.current) setHits([]);
      }
    }, 250);
  };
  return (
    <Command shouldFilter={false} className={className}>
      <CommandInput placeholder="Имя гостя" value={query} onValueChange={search} />
      <CommandList>
        <CommandEmpty>{query.trim().length < 2 ? "Начните вводить имя" : "Никого не нашли"}</CommandEmpty>
        {hits.map((g) => (
          <CommandItem key={g.id} value={g.id} onSelect={() => onSelect(g)}>
            <FriendAvatar friend={g} className="size-7 text-[11px]" />
            <span className="min-w-0 flex-1 truncate">{g.name}</span>
            {g.hint && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{g.hint}</span>}
          </CommandItem>
        ))}
      </CommandList>
    </Command>
  );
}

/** Знакомые гостя чипами; с правом — крестик и «Добавить» с поиском по базе гостей. */
export function GuestFriendsEditor({ guestId, friends, canManage, onAdd, onRemove, find }: {
  guestId: string;
  friends: GuestFriend[];
  canManage: boolean;
  onAdd: (friend: GuestFriend) => Promise<void>;
  onRemove: (friend: GuestFriend) => Promise<void>;
  find: (query: string) => Promise<GuestFriend[]>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {friends.map((f) => (
        <span key={f.id} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-muted pl-1 pr-1 text-[13px]">
          <FriendAvatar friend={f} className="size-6" />
          <span className={canManage ? undefined : "pr-2"}>{f.name}</span>
          {canManage && (
            <button
              type="button"
              aria-label={`Убрать из знакомых: ${f.name}`}
              className="flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onRemove(f);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <X className="size-3.5" />
            </button>
          )}
        </span>
      ))}
      {friends.length === 0 && !canManage && <span className="text-sm text-muted-foreground">Знакомых пока не отметили</span>}
      {canManage && (
        // Окно закрылось — поиск размонтирован, набранное и найденное сбрасываются.
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" size="sm" disabled={busy}>
              <Plus />
              Добавить
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 p-0">
            <GuestSearch
              find={find}
              exclude={(g) => g.id === guestId || friends.some((f) => f.id === g.id)}
              onSelect={async (g) => {
                setOpen(false);
                setBusy(true);
                try {
                  await onAdd(g);
                } finally {
                  setBusy(false);
                }
              }}
            />
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}
