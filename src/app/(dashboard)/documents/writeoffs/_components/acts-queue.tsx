"use client";

import { ClipboardCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DrawerAvatar } from "@/components/ui/drawer-blocks";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { ProductPhoto } from "@/components/shared/stock-acts/product-picker";
import { formatDayMonthTime } from "@/lib/format/date";
import { countRu } from "@/lib/format/plural";
import { actStatusView } from "@/lib/stock/acts/form";
import type { StockActCard } from "@/lib/stock/acts/card";

export type QueueState = { kind: "ready" } | { kind: "loading" } | { kind: "error"; message: string };

/**
 * «Ждут проведения»: акты из Sheerly, которые ответственный проводит, — старые сверху.
 * Ниже — проведённые за последние дни (там же «Отменить проведение»). Нажатие — карточка акта.
 */
export function ActsQueue({
  acts,
  posted,
  state,
  timezone,
  label = "Ждут проведения",
  emptyTitle = "Все акты проведены",
  emptyDescription = "Новые списания сотрудников появятся здесь",
  onRetryLoad,
  onOpen,
}: {
  acts: StockActCard[];
  posted: StockActCard[];
  state: QueueState;
  timezone: string;
  /** Подпись списка для читалок и тексты пустого списка. */
  label?: string;
  emptyTitle?: string;
  emptyDescription?: string;
  onRetryLoad: () => void;
  onOpen: (card: StockActCard) => void;
}) {
  if (state.kind === "loading" && acts.length === 0 && posted.length === 0)
    return (
      <div className="space-y-3" aria-busy aria-label="Загружаем акты">
        <Skeleton className="h-24 rounded-lg" />
        <Skeleton className="h-24 rounded-lg" />
      </div>
    );

  return (
    <div className="space-y-6">
      {state.kind === "error" && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm"
        >
          <p>{state.message}</p>
          <Button variant="outline" size="sm" className="shrink-0" onClick={onRetryLoad}>
            Повторить
          </Button>
        </div>
      )}
      {acts.length === 0 && state.kind !== "error" ? (
        <EmptyState
          icon={ClipboardCheck}
          illustration="empty"
          title={emptyTitle}
          description={emptyDescription}
        />
      ) : (
        <ActList acts={acts} timezone={timezone} onOpen={onOpen} label={label} />
      )}
      {posted.length > 0 && (
        <section className="space-y-3" aria-label="Проведены за последние дни">
          <h2 className="text-sm font-medium text-muted-foreground">Проведены за последние дни</h2>
          <ActList acts={posted} timezone={timezone} onOpen={onOpen} label="Проведены за последние дни" />
        </section>
      )}
    </div>
  );
}

function ActList({
  acts,
  timezone,
  label,
  onOpen,
}: {
  acts: StockActCard[];
  timezone: string;
  label: string;
  onOpen: (card: StockActCard) => void;
}) {
  const now = new Date();
  return (
    <ul className="space-y-3" aria-label={label}>
      {acts.map((card) => {
        const view = actStatusView(card.status);
        const previews = card.lines
          .map((l) => ({ id: l.id, url: l.photoUrl ?? l.catalogPhotoUrl, name: l.name }))
          .slice(0, 4);
        const names = card.lines.map((l) => l.name);
        return (
          <li key={card.id}>
            <button
              type="button"
              className="flex w-full min-w-0 flex-col gap-3 rounded-lg border bg-background p-4 text-left transition-colors duration-200 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-row sm:items-center"
              onClick={() => onOpen(card)}
            >
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <DrawerAvatar name={card.author.name} src={card.author.avatarUrl} />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="break-words text-sm font-medium">
                    {card.author.name}
                  </p>
                  <p className="text-[13px] text-muted-foreground">
                    {[formatDayMonthTime(card.occurredAt, now, timezone), countRu(card.lines.length, "позиция", "позиции", "позиций")]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  <p className="break-words text-[13px] text-muted-foreground">
                    {names.length > 3 ? `${names.slice(0, 3).join(", ")} и ещё ${names.length - 3}` : names.join(", ")}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-3 pl-11 sm:pl-0">
                <div className="flex -space-x-2">
                  {previews.map((p) => (
                    <ProductPhoto key={p.id} url={p.url} name={p.name} className="size-9 rounded-md ring-2 ring-background" />
                  ))}
                </div>
                {view && (
                  <StatusBadge tone={view.tone} className="ml-auto sm:ml-0">
                    {view.label}
                  </StatusBadge>
                )}
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
