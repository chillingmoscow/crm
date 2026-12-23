"use client";

import { useMemo, useState } from "react";
import { Link2, MessageSquareOff, MoreHorizontal, Pencil, SmilePlus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { cn } from "@/lib/utils";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  extractMentionsFromCommentBody,
} from "@/components/knowledge/blocks/kb-comment-mention-dropdown";
import {
  type PageComment,
  togglePageCommentReaction,
  updatePageComment,
  deletePageComment,
} from "@/lib/knowledge/page-comments";
import { CommentBodyRenderer, extractPlainText } from "./comment-body-renderer";
import { PageCommentComposer } from "./page-comment-composer";
import { buildCommentLink } from "./page-comment-copy-link";
import { useLocalDateTimeText } from "@/components/shared/local-date-time";
import { formatDayMonthShort } from "@/lib/format/date";
import { PersonAvatar } from "@/components/people/person-avatar";

interface PageCommentUser {
  id: string;
  fullName: string;
  avatarUrl: string | null;
}

interface PageCommentItemProps {
  comment: PageComment;
  /** Resolved авторская инфа. `null` если не нашли (placeholder). */
  author: PageCommentUser | null;
  currentUserId: string;
  /** Может ли юзер реагировать / комментировать. */
  canComment: boolean;
  /** Editor-permission: может удалять чужие comments / threads.
   *  Reserved для будущей админ-операции — в MVP delete только для
   *  автора (через action menu ниже). */
  canEdit?: boolean;
  currentUserName: string | null;
  currentUserAvatarUrl: string | null;
  /** Optimistic-update коллбэки от родительского контейнера. */
  onLocalUpdate: (commentId: string, body: unknown[]) => void;
  onLocalDelete: (commentId: string) => void;
  /** Откатить optimistic delete (RPC упала, deletedAt → null). */
  onLocalRestore: (commentId: string) => void;
  onLocalReact: (commentId: string, emoji: string, add: boolean) => void;
}

const QUICK_EMOJIS = ["👍", "❤️", "🎉", "👀", "😄", "🙌"];

/**
 * Один page-level comment в ленте.
 *
 * Layout:
 *   ┌────┐  Имя автора · 5m ago                  [⋯]
 *   │ AV │  Текст комментария с @-mention'ами
 *   └────┘  [👍 2]  [❤️ 1]  [+]
 *
 * Действия:
 *   • [⋯] меню: «Редактировать» (только автор), «Скопировать ссылку»
 *     (всем), «Удалить» (только автор)
 *   • [+] react: popover с QUICK_EMOJIS
 *   • Клик по существующему reaction-chip'у: toggle для current user
 *
 * Soft-deleted comment рендерится как tombstone «Комментарий удалён».
 */
export function PageCommentItem({
  comment,
  author,
  currentUserId,
  canComment,
  currentUserName,
  currentUserAvatarUrl,
  onLocalUpdate,
  onLocalDelete,
  onLocalRestore,
  onLocalReact,
}: PageCommentItemProps) {
  const createdText = useLocalDateTimeText(comment.createdAt);
  const updatedText = useLocalDateTimeText(comment.updatedAt);
  const [editing, setEditing] = useState(false);

  const isAuthor = comment.authorId === currentUserId;

  const initialMentions = useMemo(
    () => extractMentionsFromCommentBody(comment.body),
    [comment.body],
  );
  const initialText = useMemo(
    () => extractPlainText(comment.body),
    [comment.body],
  );

  if (comment.deletedAt) {
    return (
      <div id={`comment-${comment.id}`} className="flex items-center gap-2">
        {/* Вместо пустого кружка — значок в круге размером с аватар. */}
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <MessageSquareOff className="size-3.5" />
        </span>
        <div className="flex-1 min-w-0 text-[13px] text-muted-foreground">
          Комментарий удалён
        </div>
      </div>
    );
  }

  if (editing) {
    return (
      <PageCommentComposer
        currentUserName={currentUserName}
        currentUserAvatarUrl={currentUserAvatarUrl}
        initialText={initialText}
        initialMentions={initialMentions}
        autoFocus
        onSubmit={async (body) => {
          await updatePageComment({ commentId: comment.id, body });
          onLocalUpdate(comment.id, body);
          setEditing(false);
        }}
        onCancel={() => setEditing(false)}
      />
    );
  }

  const authorName = author?.fullName ?? "Удалённый пользователь";
  const authorAvatar = author?.avatarUrl ?? null;

  return (
    <div id={`comment-${comment.id}`} className="group flex items-start gap-2">
      <PersonAvatar src={authorAvatar} name={authorName} size="md" />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-0.5">
          <span className="min-w-0 break-words text-sm font-semibold text-foreground">
            {authorName}
          </span>
          <span
            className="text-xs text-muted-foreground shrink-0"
            data-tip={createdText}
          >
            {formatRelative(comment.createdAt)}
          </span>
          {comment.updatedAt !== comment.createdAt && (
            <span
              className="text-xs text-muted-foreground/70 shrink-0"
              data-tip={`Изменён ${updatedText}`}
            >
              · изменён
            </span>
          )}
          {/* Action-меню справа, видимо на hover (как в Notion). На сенсорном
              экране наведения нет — там видно всегда, промежуток под зону
              нажатия `touch-target`. */}
          <div className="ml-auto flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity [@media(pointer:coarse)]:gap-2.5 [@media(pointer:coarse)]:opacity-100">
            {canComment && (
              <ReactPopover
                onPick={async (emoji) => {
                  const userIds = comment.reactions[emoji] ?? [];
                  const already = userIds.includes(currentUserId);
                  if (already) return;
                  onLocalReact(comment.id, emoji, true);
                  try {
                    await togglePageCommentReaction({
                      commentId: comment.id,
                      emoji,
                      add: true,
                    });
                  } catch (err) {
                    console.error("[page-comment] react failed", err);
                    onLocalReact(comment.id, emoji, false); // rollback
                  }
                }}
              />
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Действия с комментарием"
                  className="touch-target inline-flex items-center justify-center size-6 rounded text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                >
                  <MoreHorizontal className="size-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                {isAuthor && (
                  <DropdownMenuItem onSelect={() => setEditing(true)}>
                    <Pencil className="size-4 mr-2" />
                    Редактировать
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onSelect={() => {
                    const link = buildCommentLink(window.location.href, comment.id);
                    void navigator.clipboard
                      .writeText(link)
                      .then(() => toast.success("Ссылка скопирована"))
                      .catch(() => toast.error("Не удалось скопировать ссылку"));
                  }}
                >
                  <Link2 className="size-4 mr-2" />
                  Скопировать ссылку
                </DropdownMenuItem>
                {isAuthor && (
                  <DropdownMenuItem
                    onSelect={async () => {
                      onLocalDelete(comment.id);
                      try {
                        await deletePageComment({
                          commentId: comment.id,
                          threadId: comment.threadId,
                        });
                      } catch (err) {
                        console.error("[page-comment] delete failed", err);
                        onLocalRestore(comment.id);
                      }
                    }}
                    className="text-destructive focus:text-destructive"
                  >
                    <Trash2 className="size-4 mr-2" />
                    Удалить
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        <div className="text-sm text-foreground">
          <CommentBodyRenderer body={comment.body} />
        </div>
        <ReactionRow
          reactions={comment.reactions}
          currentUserId={currentUserId}
          canReact={canComment}
          onToggle={async (emoji, add) => {
            onLocalReact(comment.id, emoji, add);
            try {
              await togglePageCommentReaction({
                commentId: comment.id,
                emoji,
                add,
              });
            } catch (err) {
              console.error("[page-comment] reaction toggle failed", err);
              onLocalReact(comment.id, emoji, !add); // rollback
            }
          }}
        />
      </div>
    </div>
  );
}

function ReactPopover({ onPick }: { onPick: (emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Добавить реакцию"
          data-tip="Добавить реакцию"
          className="touch-target inline-flex items-center justify-center size-6 rounded text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
        >
          <SmilePlus className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        sideOffset={6}
        className="w-auto p-1 rounded-lg"
      >
        <div className="flex items-center gap-0.5">
          {QUICK_EMOJIS.map((e) => (
            <button
              key={e}
              type="button"
              onClick={() => {
                onPick(e);
                setOpen(false);
              }}
              className="text-lg p-1 rounded hover:bg-accent transition-colors"
              aria-label={`Реакция ${e}`}
            >
              {e}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function ReactionRow({
  reactions,
  currentUserId,
  canReact,
  onToggle,
}: {
  reactions: Record<string, string[]>;
  currentUserId: string;
  canReact: boolean;
  onToggle: (emoji: string, add: boolean) => void;
}) {
  const entries = Object.entries(reactions).filter(
    ([, ids]) => ids.length > 0,
  );
  if (entries.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1 mt-1.5">
      {entries.map(([emoji, userIds]) => {
        const isMine = userIds.includes(currentUserId);
        return (
          <button
            key={emoji}
            type="button"
            disabled={!canReact}
            onClick={() => onToggle(emoji, !isMine)}
            className={cn(
              "inline-flex items-center gap-1 h-6 px-1.5 rounded-md border text-xs transition-colors",
              isMine
                ? "bg-brand/10 border-brand/40 text-brand hover:bg-brand/15"
                : "bg-muted/50 border-border hover:bg-accent",
              !canReact && "cursor-not-allowed opacity-60",
            )}
          >
            <span className="text-sm leading-none">{emoji}</span>
            <span className="font-medium tabular-nums">{userIds.length}</span>
          </button>
        );
      })}
    </div>
  );
}


/** Краткое относительное время: «5m», «3h», «вчера», «12 янв». */
function formatRelative(iso: string): string {
  const now = Date.now();
  const then = new Date(iso).getTime();
  const diffSec = Math.floor((now - then) / 1000);
  if (diffSec < 60) return "только что";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} мин назад`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} ч назад`;
  if (diffSec < 86400 * 2) return "вчера";
  if (diffSec < 86400 * 7) return `${Math.floor(diffSec / 86400)} дн назад`;
  return formatDayMonthShort(iso) ?? "";
}
