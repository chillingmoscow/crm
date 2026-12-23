"use client";

import { DrawerAvatar } from "@/components/ui/drawer-blocks";
import { StatusBadge } from "@/components/ui/status-badge";
import { ActPreview } from "./act-preview";
import { ProductPhoto } from "@/components/shared/stock-acts/product-photo";
import { formatDayMonthTime } from "@/lib/format/date";
import { countRu } from "@/lib/format/plural";
import { actStatusView } from "@/lib/stock/acts/form";
import { formatSmall, isActInProgress } from "@/lib/stock/acts/processing";
import type { StockActCard } from "@/lib/stock/acts/card";

/**
 * Карточки актов Sheerly: автор, когда, что и статус. Нажатие — карточка акта. Загрузку и
 * ошибку показывает экран.
 */
export function ActList({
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
        const view = actStatusView(card.status, isActInProgress(card));
        // У переработки важно, что получилось, — табаков в ней десятки, и фото у них нет.
        const previews = card.processing
          ? []
          : card.lines.map((l) => ({ id: l.id, url: l.catalogPhotoUrl, name: l.name, kind: l.productKind })).slice(0, 4);
        const names = card.processing
          ? card.processing.results.map((r) => `${r.name} — ${formatSmall(r.quantity, r.unitName)}`)
          : card.lines.map((l) => l.name);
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
                  <ActPreview
                    comment={card.comment}
                    lines={card.lines.map((l) => ({
                      id: l.id,
                      name: l.name,
                      unit: l.unitName,
                      quantity: l.quantity,
                      text: card.processing ? formatSmall(l.quantity, l.unitName) : undefined,
                    }))}
                  >
                    <p className="break-words text-[13px] text-muted-foreground">
                      {names.length > 3 ? `${names.slice(0, 3).join(", ")} и ещё ${names.length - 3}` : names.join(", ")}
                    </p>
                  </ActPreview>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-3 pl-11 sm:pl-0">
                <div className="flex -space-x-2">
                  {previews.map((p) => (
                    <ProductPhoto key={p.id} url={p.url} name={p.name} kind={p.kind} className="size-9 rounded-md ring-2 ring-background" />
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
