"use client";

import { useCallback, useState, type ReactNode } from "react";
import { toast } from "sonner";

import {
  deleteStockAct as deleteStockActRaw,
  postStockActAction as postStockActActionRaw,
  rejectStockAct as rejectStockActRaw,
  retrySendStockAct as retrySendStockActRaw,
  unpostStockActAction as unpostStockActActionRaw,
} from "@/app/(dashboard)/documents/writeoffs/acts-actions";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { actionErrorMessage, unwrapAction } from "@/lib/actions/result";
import { deploySafe } from "@/lib/deploy/client";
import type { StockActCard } from "@/lib/stock/acts/card";
import type { PayerPool } from "@/lib/stock/acts/ports";
import type { Shortage } from "@/lib/stock/acts/post";
import { actWords } from "@/lib/stock/acts/words";
import { cn } from "@/lib/utils";

const deleteStockAct = deploySafe(deleteStockActRaw);
const postStockAct = deploySafe(postStockActActionRaw);
const rejectStockAct = deploySafe(rejectStockActRaw);
const retrySendStockAct = deploySafe(retrySendStockActRaw);
const unpostStockAct = deploySafe(unpostStockActActionRaw);

const UNSENT = new Set(["saved", "send_failed", "send_unknown"]);
export const isUnsent = (status: string) => UNSENT.has(status);
/** Есть ли что делать с карточкой: проведённую меняет только тот, кто проводит, отклонённую — никто. */
export const hasActActions = (status: string, canPost: boolean) =>
  status !== "rejected" && (canPost || (status !== "posted" && status !== "posting"));
const MAX_REJECT_REASON = 500;

type Busy = "post" | "reject" | "delete" | "unpost" | "resend" | null;

/**
 * Действия карточки акта или накладной: провести, отправить ещё раз, отклонить, удалить, отменить
 * проведение. Отдаёт подвал панели и окна подтверждения; после каждого действия — `onChanged`.
 */
export function useActActions({
  card,
  own,
  canPost,
  blocker = null,
  inProgress = false,
  payer = null,
  onPosted,
  onResent,
  onClose,
  onEdit,
  onChanged,
}: {
  card: StockActCard;
  own: boolean;
  canPost: boolean;
  /** Почему нельзя провести: текст над кнопками. */
  blocker?: string | null;
  /** Проводится сама (переработка): действий нет. */
  inProgress?: boolean;
  /** Плательщик, которого выбрали при проведении. */
  payer?: { pool: PayerPool; key: string | null } | null;
  onPosted: (result: { shortages: Shortage[]; notice: string | null }) => void;
  onResent?: () => void;
  onClose: () => void;
  onEdit: (card: StockActCard) => void;
  onChanged: () => Promise<unknown> | void;
}): { busy: boolean; footer: ReactNode; dialogs: ReactNode } {
  const words = actWords(card.kind);
  const unsent = isUnsent(card.status) && !inProgress;
  const posted = card.status === "posted";
  const posting = card.status === "posting";
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [unpostOpen, setUnpostOpen] = useState(false);
  const [unpostError, setUnpostError] = useState<string | null>(null);
  const run = useCallback(
    async (kind: Exclude<Busy, null>, fn: () => Promise<void>, onError: (message: string) => void) => {
      if (busy) return;
      setBusy(kind);
      onError("");
      try {
        await fn();
      } catch (e) {
        onError(actionErrorMessage(e, "Нет ответа от сервера. Обновите карточку и проверьте"));
      } finally {
        setBusy(null);
      }
    },
    [busy],
  );
  const setPanelError = (m: string) => setError(m || null);

  const post = () =>
    run(
      "post",
      async () => {
        let r;
        try {
          r = unwrapAction(await postStockAct(card.id, card.revision, payer));
        } catch (e) {
          // Сбой мог оставить акт «Проводится» (часть документов проведена): карточка
          // перечитывается, ошибка остаётся в подвале.
          await onChanged();
          throw e;
        }
        onPosted(r);
        onClose();
        await onChanged();
      },
      setPanelError,
    );

  const resend = () =>
    run(
      "resend",
      async () => {
        const r = unwrapAction(await retrySendStockAct(card.id));
        if (r.status === "posted") toast.success(words.posted);
        else if (r.status === "pending" && !card.autoPost) toast.success(words.sent);
        else toast.warning(words.notAccepted, { description: r.error ?? "Отправим ещё раз автоматически" });
        await onChanged();
        onResent?.();
      },
      setPanelError,
    );

  const reject = () =>
    run(
      "reject",
      async () => {
        const r = unwrapAction(await rejectStockAct(card.id, card.revision, rejectReason.trim()));
        setRejectOpen(false);
        toast.success(words.rejected, {
          description: r.removedInQuickResto ? undefined : "Черновик в Quick Resto уберём автоматически",
        });
        onClose();
        await onChanged();
      },
      (m) => setRejectError(m || null),
    );

  const remove = () =>
    run(
      "delete",
      async () => {
        unwrapAction(await deleteStockAct(card.id, card.revision));
        setDeleteOpen(false);
        toast.success(words.deleted);
        onClose();
        await onChanged();
      },
      (m) => setDeleteError(m || null),
    );

  const unpost = () =>
    run(
      "unpost",
      async () => {
        try {
          unwrapAction(await unpostStockAct(card.id));
        } catch (e) {
          // Сбой отмены записан в акт (`last_error`): карточка перечитывается, текст — в окне.
          await onChanged();
          throw e;
        }
        setUnpostOpen(false);
        toast.success("Проведение отменено", { description: words.waits });
        onClose();
        await onChanged();
      },
      (m) => setUnpostError(m || null),
    );

  const idle = inProgress || !hasActActions(card.status, canPost);
  const footer = idle ? undefined : (
    <div className="flex w-full flex-col gap-3">
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : blocker && !posted ? (
        <p className="text-xs text-muted-foreground">{blocker}</p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {posted || posting ? (
          <Button
            variant="outline"
            className={cn(posted && "min-w-32")}
            disabled={busy !== null}
            onClick={() => {
              setUnpostError(null);
              setUnpostOpen(true);
            }}
          >
            Отменить проведение
          </Button>
        ) : (
          <>
            <Button
              variant="ghost"
              className="mr-auto text-destructive hover:text-destructive"
              disabled={busy !== null}
              onClick={() => {
                if (own) {
                  setDeleteError(null);
                  setDeleteOpen(true);
                } else {
                  setRejectError(null);
                  setRejectOpen(true);
                }
              }}
            >
              {own ? "Удалить" : "Отклонить"}
            </Button>
            <Button
              variant="outline"
              disabled={busy !== null}
              onClick={() => {
                onClose();
                onEdit(card);
              }}
            >
              Изменить
            </Button>
          </>
        )}
        {unsent && (
          <Button
            className="min-w-32"
            status={busy === "resend" ? "pending" : "idle"}
            disabled={busy !== null}
            onClick={() => void resend()}
          >
            Отправить ещё раз
          </Button>
        )}
        {canPost && !posted && !unsent && (
          <Button
            className="min-w-32"
            status={busy === "post" ? "pending" : "idle"}
            disabled={busy !== null || !!blocker}
            onClick={() => void post()}
          >
            {posting ? "Провести ещё раз" : "Провести"}
          </Button>
        )}
      </div>
    </div>
  );

  const dialogs = (
    <>
      <ConfirmDialog
        open={rejectOpen}
        onOpenChange={(v) => {
          if (!v && busy === null) setRejectOpen(false);
        }}
        tone="destructive"
        title={`${words.reject}?`}
        description={`${card.author.name} ${words.rejectSeen}`}
        consequences={
          card.qrNumbers.length > 0 ? [{ text: `${words.draft} удалится из Quick Resto`, kind: "remove" }] : undefined
        }
        confirmLabel={words.reject}
        pendingLabel="Отклоняем…"
        busy={busy === "reject"}
        confirmDisabled={!rejectReason.trim()}
        error={rejectError}
        onConfirm={() => void reject()}
      >
        <Field id="stock-act-reject-reason" label="Причина" required>
          {(control) => (
            <Textarea
              {...control}
              rows={3}
              maxLength={MAX_REJECT_REASON}
              value={rejectReason}
              disabled={busy !== null}
              placeholder="Например: не та позиция, оформите заново"
              onChange={(e) => setRejectReason(e.target.value)}
            />
          )}
        </Field>
      </ConfirmDialog>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={(v) => {
          if (!v && busy === null) setDeleteOpen(false);
        }}
        tone="destructive"
        title={`${words.delete}?`}
        description={`${words.gone} из списка${card.qrNumbers.length > 0 ? " и из Quick Resto" : ""}`}
        consequences={[{ text: "Удаление нельзя отменить", kind: "irreversible" }]}
        confirmLabel={words.delete}
        pendingLabel="Удаляем…"
        busy={busy === "delete"}
        error={deleteError}
        onConfirm={() => void remove()}
      />

      <ConfirmDialog
        open={unpostOpen}
        onOpenChange={(v) => {
          if (!v && busy === null) setUnpostOpen(false);
        }}
        tone="warning"
        title="Отменить проведение?"
        description={words.unpost}
        consequences={[{ text: "Остатки в Quick Resto вернутся к значениям до проведения", kind: "info" }]}
        confirmLabel="Отменить проведение"
        pendingLabel="Отменяем…"
        cancelLabel="Не отменять"
        busy={busy === "unpost"}
        error={unpostError}
        onConfirm={() => void unpost()}
      />
    </>
  );

  return { busy: busy !== null, footer, dialogs };
}
