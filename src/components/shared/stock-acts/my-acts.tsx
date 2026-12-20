"use client";

import { useState } from "react";
import { AlertCircle, ClipboardList, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { unwrapAction } from "@/lib/actions/result";
import { deploySafe } from "@/lib/deploy/client";
import { formatDayMonthTime } from "@/lib/format/date";
import { formatInventoryQuantity } from "@/lib/format/amount";
import { actStatusView } from "@/lib/stock/acts/form";
import type { StockActCard } from "@/lib/stock/acts/card";
import {
  deleteStockAct as deleteStockActRaw,
  retrySendStockAct as retrySendStockActRaw,
} from "@/app/(dashboard)/documents/writeoffs/acts-actions";
import { ProductPhoto } from "./product-picker";

const deleteStockAct = deploySafe(deleteStockActRaw);
const retrySendStockAct = deploySafe(retrySendStockActRaw);

const KIND_LABEL: Record<string, string> = { writeoff: "Списание", cooking: "Приготовление", processing: "Переработка" };

/**
 * «Мои акты»: свои акты за 30 дней, новые сверху, со статусом. Пока акт не проведён, его
 * можно изменить или удалить (удаление убирает и черновик в Quick Resto); неотправленный —
 * отправить ещё раз. После любого действия — `onChanged`: экран перечитывает список сам.
 */
export function MyActs({
  acts,
  state,
  onRetryLoad,
  onEdit,
  onChanged,
}: {
  acts: StockActCard[];
  /** Загрузка списка: `loading` — скелетон, `error` — блок с повтором над прежним списком. */
  state: { kind: "ready" } | { kind: "loading" } | { kind: "error"; message: string };
  onRetryLoad: () => void;
  onEdit: (card: StockActCard) => void;
  onChanged: () => Promise<unknown> | void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<StockActCard | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [viewer, setViewer] = useState<{ url: string; name: string } | null>(null);
  const shown = acts.filter((a) => actStatusView(a.status) !== null);

  async function resend(card: StockActCard) {
    if (busyId) return;
    setBusyId(card.id);
    try {
      const r = unwrapAction(await retrySendStockAct(card.id));
      if (r.status === "pending") toast.success("Акт отправлен и ждёт проведения");
      else toast.warning("Quick Resto пока не принял акт", { description: "Отправим ещё раз автоматически" });
      await onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось отправить акт в Quick Resto");
    } finally {
      setBusyId(null);
    }
  }

  async function remove() {
    if (!toDelete || busyId) return;
    setBusyId(toDelete.id);
    setDeleteError(null);
    try {
      unwrapAction(await deleteStockAct(toDelete.id, toDelete.revision));
      setToDelete(null);
      toast.success("Акт удалён");
      await onChanged();
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : "Не удалось удалить акт");
    } finally {
      setBusyId(null);
    }
  }

  if (state.kind === "loading" && shown.length === 0)
    return (
      <div className="space-y-3" aria-busy aria-label="Загружаем акты">
        <Skeleton className="h-32 rounded-lg" />
        <Skeleton className="h-32 rounded-lg" />
      </div>
    );

  return (
    <div className="space-y-3">
      {state.kind === "error" && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
          <p>{state.message}</p>
          <Button variant="outline" size="sm" className="shrink-0" onClick={onRetryLoad}>
            Повторить
          </Button>
        </div>
      )}
      {shown.length === 0 && state.kind !== "error" ? (
        <EmptyState
          icon={ClipboardList}
          illustration="empty"
          title="Актов пока нет"
          description="Здесь будут ваши списания и приготовления за последние 30 дней"
        />
      ) : (
        <ul className="space-y-3">
          {shown.map((card) => {
            const view = actStatusView(card.status)!;
            const busy = busyId === card.id;
            return (
              <li key={card.id} className="space-y-3 rounded-lg border bg-background p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">
                      {KIND_LABEL[card.kind] ?? "Акт"} · {formatDayMonthTime(card.occurredAt) ?? "—"}
                    </p>
                    {card.qrNumbers.length > 0 && (
                      <p className="text-[13px] text-muted-foreground">Quick Resto: {card.qrNumbers.join(", ")}</p>
                    )}
                  </div>
                  <StatusBadge tone={view.tone} className="shrink-0">
                    {view.label}
                  </StatusBadge>
                </div>

                <ul className="space-y-2">
                  {card.lines.map((line) => {
                    const photo = line.photoUrl ?? line.catalogPhotoUrl;
                    return (
                      <li key={line.id} className="flex min-w-0 items-center gap-3">
                        {photo ? (
                          <button
                            type="button"
                            className="shrink-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            aria-label={`Фото: ${line.name}`}
                            onClick={() => setViewer({ url: line.photoUrl ?? photo, name: line.name })}
                          >
                            <ProductPhoto url={photo} name={line.name} className="size-9 rounded-md" />
                          </button>
                        ) : (
                          <ProductPhoto url={null} name={line.name} className="size-9 rounded-md" />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="break-words text-sm">{line.name}</p>
                          <p className="text-[13px] text-muted-foreground">
                            {[
                              formatInventoryQuantity(line.quantity, line.unitName),
                              line.reason,
                              line.myFault ? "по моей вине" : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ul>

                {card.comment && <p className="break-words text-[13px] text-muted-foreground">{card.comment}</p>}
                {card.status === "rejected" && (
                  <p className="break-words text-sm">
                    Отклонён{card.rejectReason ? `: ${card.rejectReason}` : ""}
                  </p>
                )}
                {view.resend && (
                  <p className="flex items-start gap-2 text-[13px] text-muted-foreground">
                    <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
                    Акт сохранён. Отправим в Quick Resto ещё раз автоматически, оформлять заново не нужно
                  </p>
                )}

                {view.editable && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="touch-target mr-auto size-9 text-destructive hover:text-destructive"
                      aria-label="Удалить акт"
                      data-tip="Удалить акт"
                      disabled={!!busyId}
                      onClick={() => {
                        setDeleteError(null);
                        setToDelete(card);
                      }}
                    >
                      <Trash2 />
                    </Button>
                    {view.resend && (
                      <Button variant="outline" size="sm" disabled={!!busyId} onClick={() => void resend(card)}>
                        <RefreshCw className={busy ? "animate-spin" : undefined} />
                        {/* На телефоне короче: три действия в одну строку. */}
                        <span className="sm:hidden">Отправить</span>
                        <span className="hidden sm:inline">Отправить ещё раз</span>
                      </Button>
                    )}
                    <Button variant="outline" size="sm" disabled={!!busyId} onClick={() => onEdit(card)}>
                      <Pencil />
                      Изменить
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(open) => {
          if (!open && !busyId) setToDelete(null);
        }}
        tone="destructive"
        title="Удалить акт?"
        description="Акт пропадёт из «Моих актов» и из Quick Resto"
        consequences={[{ text: "Удаление нельзя отменить", kind: "irreversible" }]}
        confirmLabel="Удалить акт"
        pendingLabel="Удаляем…"
        busy={!!busyId}
        error={deleteError}
        onConfirm={() => void remove()}
      />

      <Dialog open={!!viewer} onOpenChange={(open) => !open && setViewer(null)}>
        <DialogContent className="max-w-[min(92vw,720px)] p-3">
          <DialogTitle className="sr-only">{viewer?.name ?? "Фото"}</DialogTitle>
          {viewer && (
            // eslint-disable-next-line @next/next/no-img-element -- постоянный адрес /api/media
            <img src={viewer.url} alt={viewer.name} className="max-h-[80vh] w-full rounded-lg object-contain" />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
