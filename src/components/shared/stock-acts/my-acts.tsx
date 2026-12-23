"use client";

import { useState } from "react";
import { AlertCircle, ArrowRight, ClipboardList, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Disclosure } from "@/components/shared/disclosure";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { actionErrorMessage, unwrapAction } from "@/lib/actions/result";
import { deploySafe } from "@/lib/deploy/client";
import { formatDayMonthTime } from "@/lib/format/date";
import { formatInventoryQuantity } from "@/lib/format/amount";
import { ACT_SECTION, actStatusView, type ActKind } from "@/lib/stock/acts/form";
import type { StockActCard } from "@/lib/stock/acts/card";
import { formatCents } from "@/lib/stock/acts/supply-money";
import { actWords, supplyStatusView } from "@/lib/stock/acts/words";
import { formatSmall, isActInProgress } from "@/lib/stock/acts/processing";
import { docNumber } from "@/lib/format/number";
import { countRu } from "@/lib/format/plural";
import {
  deleteStockAct as deleteStockActRaw,
  retrySendStockAct as retrySendStockActRaw,
} from "@/app/(dashboard)/documents/writeoffs/acts-actions";
import { PhotoButton, PhotoViewer, type ViewedPhoto } from "./product-photo";

const deleteStockAct = deploySafe(deleteStockActRaw);
const retrySendStockAct = deploySafe(retrySendStockActRaw);

/**
 * «Мои акты»: свои акты за 30 дней, новые сверху, со статусом. Пока акт не проведён, его
 * можно изменить или удалить (удаление убирает и черновик в Quick Resto); неотправленный —
 * отправить ещё раз. После любого действия — `onChanged`: экран перечитывает список сам.
 */
export function MyActs({
  kind,
  timezone,
  acts,
  state,
  onRetryLoad,
  onEdit,
  onChanged,
}: {
  kind: ActKind;
  /** Пояс заведения: даты актов — в нём, как и в форме. */
  timezone: string;
  acts: StockActCard[];
  /** Загрузка списка: `loading` — скелетон, `error` — блок с повтором над прежним списком. */
  state: { kind: "ready" } | { kind: "loading" } | { kind: "error"; message: string };
  onRetryLoad: () => void;
  onEdit: (card: StockActCard) => void;
  onChanged: () => Promise<unknown> | void;
}) {
  const words = actWords(kind);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<StockActCard | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [viewer, setViewer] = useState<ViewedPhoto | null>(null);
  const shown = acts.filter((a) => actStatusView(a.status) !== null);

  async function resend(card: StockActCard) {
    if (busyId) return;
    setBusyId(card.id);
    try {
      const r = unwrapAction(await retrySendStockAct(card.id));
      if (r.status === "posted") toast.success(words.posted);
      else if (r.status === "pending" && !card.autoPost) toast.success(words.sent);
      else toast.warning(words.notAccepted, { description: "Отправим ещё раз автоматически" });
      await onChanged();
    } catch (e) {
      toast.error(actionErrorMessage(e, words.sendFailed));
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
      toast.success(words.deleted);
      await onChanged();
    } catch (e) {
      setDeleteError(actionErrorMessage(e, "Не удалось удалить акт"));
    } finally {
      setBusyId(null);
    }
  }

  if (state.kind === "loading" && shown.length === 0)
    return (
      <div className="space-y-3" aria-busy aria-label={words.loading}>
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
          title={words.empty}
          description={ACT_SECTION[kind].mineEmpty}
        />
      ) : (
        <ul className="space-y-3">
          {shown.map((card) => {
            const view = (card.supply ? supplyStatusView(card.status) : actStatusView(card.status, isActInProgress(card)))!;
            const busy = busyId === card.id;
            return (
              <li key={card.id} className="space-y-3 rounded-lg border bg-background p-4">
                {/* Длинная метка на телефоне уходит под имя, а не сжимает его. */}
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
                  <div className="min-w-0 flex-[1_1_10rem]">
                    {card.supply && (
                      <p className="break-words text-sm font-medium">{card.supply.supplierName}</p>
                    )}
                    <p className={card.supply ? "text-[13px] text-muted-foreground" : "text-sm font-medium"}>
                      {card.supply && `${card.supply.number ? docNumber(card.supply.number) : "Без номера"} · `}
                      {formatDayMonthTime(card.occurredAt, new Date(), timezone) ?? "—"}
                    </p>
                    {card.qrNumbers.length > 0 && card.qrNumbers.join() !== card.supply?.number && (
                      <p className="text-[13px] text-muted-foreground">Quick Resto: {card.qrNumbers.map(docNumber).join(", ")}</p>
                    )}
                  </div>
                  <StatusBadge tone={view.tone} className="shrink-0">
                    {view.label}
                  </StatusBadge>
                </div>

                {card.processing && <ProcessingSummary card={card} />}
                {card.supply && <SupplySummary card={card} />}
                {!card.processing && !card.supply && (
                  <ul className="space-y-2">
                    {card.lines.map((line) => (
                      <li key={line.id} className="flex min-w-0 items-center gap-3">
                        <PhotoButton
                          url={line.catalogPhotoUrl}
                          fullUrl={line.catalogPhotoFullUrl}
                          name={line.name}
                          kind={line.productKind}
                          className="size-9 rounded-md"
                          onOpen={setViewer}
                        />
                        <p className="min-w-0 flex-1 break-words text-sm">{line.name}</p>
                        <p className="shrink-0 text-sm tabular-nums text-muted-foreground">
                          {formatInventoryQuantity(line.quantity, line.unitName)}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}

                {card.reason && (
                  <p className="text-[13px] text-muted-foreground">
                    Причина: <span className="text-foreground">{card.reason}</span>
                  </p>
                )}
                {card.photos.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {card.photos.map((p, i) => (
                      <PhotoButton
                        key={p.fileId}
                        url={p.url}
                        name={`Фото ${i + 1}`}
                        label={`Открыть фото ${i + 1}`}
                        className="size-12"
                        onOpen={setViewer}
                      />
                    ))}
                  </div>
                )}

                {card.comment && <p className="break-words text-[13px] text-muted-foreground">{card.comment}</p>}
                {card.status === "rejected" && (
                  <p className="break-words text-sm">
                    {words.rejectedMark}{card.rejectReason ? `: ${card.rejectReason}` : ""}
                  </p>
                )}
                {/* Проведение переработки сорвалось: повторим сами, автору делать нечего. */}
                {card.autoPost && card.status === "posting" && card.lastError && (
                  <p className="flex items-start gap-2 text-[13px] text-muted-foreground">
                    <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
                    Quick Resto не закончил проведение. Попробуем ещё раз сами, оформлять заново не нужно
                  </p>
                )}
                {view.resend && (
                  <p className="flex items-start gap-2 text-[13px] text-muted-foreground">
                    <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
                    {card.supply?.hold
                      ? `${words.saved}, но сама не отправится${card.lastError ? `: ${card.lastError}` : ""}. Проверьте её и отправьте ещё раз`
                      : `${words.saved}. ${card.autoPost ? "Проведём его в Quick Resto" : "Отправим в Quick Resto ещё раз"} автоматически, ${words.redo}`}
                  </p>
                )}

                {view.editable && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="touch-target mr-auto size-9 text-destructive hover:text-destructive"
                      aria-label={words.delete}
                      data-tip={words.delete}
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
        title={`${words.delete}?`}
        description={`${words.gone} из ${words.mine} и из Quick Resto`}
        consequences={[{ text: "Удаление нельзя отменить", kind: "irreversible" }]}
        confirmLabel={words.delete}
        pendingLabel="Удаляем…"
        busy={!!busyId}
        error={deleteError}
        onConfirm={() => void remove()}
      />

      <PhotoViewer photo={viewer} onClose={() => setViewer(null)} />
    </div>
  );
}

/** Накладная в списке автора: сумма и сколько позиций; сами позиции — под строкой. */
function SupplySummary({ card }: { card: StockActCard }) {
  return (
    <div className="space-y-1">
      <p className="text-lg font-semibold tabular-nums">
        {formatCents(card.lines.reduce((sum, l) => sum + (l.amountCents ?? 0), 0))}
      </p>
      <Disclosure
        title={countRu(card.lines.length, "позиция", "позиции", "позиций")}
        triggerClassName="min-h-9 text-[13px] text-muted-foreground"
      >
        <ul className="space-y-1.5 pt-1">
          {card.lines.map((l) => (
            <li key={l.id} className="flex min-w-0 items-start justify-between gap-3 text-[13px]">
              <span className="min-w-0 break-words">
                {l.name}
                <span className="block text-muted-foreground">{formatInventoryQuantity(l.quantity, l.unitName)}</span>
              </span>
              <span className="shrink-0 tabular-nums">{formatCents(l.amountCents ?? 0)}</span>
            </li>
          ))}
        </ul>
      </Disclosure>
    </div>
  );
}

/** Переработка в списке автора: откуда и куда, что получилось; сами позиции — под строкой. */
function ProcessingSummary({ card }: { card: StockActCard }) {
  const p = card.processing!;
  return (
    <div className="space-y-2">
      {p.fromStore && p.toStore && (
        <p className="flex flex-wrap items-center gap-x-1.5 text-[13px] text-muted-foreground">
          {p.fromStore}
          <ArrowRight className="size-3.5 shrink-0" role="img" aria-label="на склад" />
          {p.toStore}
        </p>
      )}
      <ul className="space-y-1">
        {p.results.map((r) => (
          <li key={r.id} className="flex min-w-0 items-start justify-between gap-3 text-sm">
            <span className="min-w-0 break-words">{r.name}</span>
            <span className="shrink-0 font-medium tabular-nums">{formatSmall(r.quantity, r.unitName)}</span>
          </li>
        ))}
      </ul>
      <Disclosure
        title={countRu(card.lines.length, "позиция", "позиции", "позиций")}
        triggerClassName="min-h-9 text-[13px] text-muted-foreground"
      >
        <ul className="space-y-1.5 pt-1">
          {card.lines.map((l) => (
            <li key={l.id} className="flex min-w-0 items-start justify-between gap-3 text-[13px]">
              <span className="min-w-0 break-words">{l.name}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{formatSmall(l.quantity, l.unitName)}</span>
            </li>
          ))}
        </ul>
      </Disclosure>
    </div>
  );
}
