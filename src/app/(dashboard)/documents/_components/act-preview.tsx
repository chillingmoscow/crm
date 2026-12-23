"use client";

import type { ReactNode } from "react";
import { PackageMinus } from "lucide-react";

import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { formatInventoryQuantity } from "@/lib/format/amount";
import { countRu } from "@/lib/format/plural";

export type ActPreviewLine = {
  id: string;
  name: string;
  unit: string | null;
  quantity: number | null;
  /** Готовая подпись количества (граммы переработки). */
  text?: string;
};

/** Больше строк окно не вмещает: остальное — в самом акте. */
const MAX_LINES = 10;

/**
 * Что в акте — мини-окном по наведению на его номер, как «Прошлые акты» в итогах
 * инвентаризации. Данные уже на странице, запроса нет. На сенсорном экране наведения нет:
 * там акт открывают нажатием. Обёртка нужна вокруг одного элемента, который принимает ref.
 */
export function ActPreview({
  lines,
  comment,
  children,
}: {
  lines: readonly ActPreviewLine[];
  comment?: string | null;
  children: ReactNode;
}) {
  if (lines.length === 0) return children;
  const rest = lines.length - MAX_LINES;
  return (
    <HoverCard openDelay={350} closeDelay={120}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent className="w-[min(24rem,calc(100vw-2rem))] space-y-2">
        <p className="flex items-center gap-2 text-xs font-medium">
          <PackageMinus className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {countRu(lines.length, "позиция", "позиции", "позиций")}
        </p>
        <ul className="space-y-1.5">
          {lines.slice(0, MAX_LINES).map((l) => (
            <li key={l.id} className="flex items-baseline justify-between gap-4 text-xs">
              <span className="min-w-0 break-words">{l.name}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {l.text ?? (l.quantity === null ? "—" : formatInventoryQuantity(l.quantity, l.unit))}
              </span>
            </li>
          ))}
        </ul>
        {rest > 0 && <p className="text-xs text-muted-foreground">И ещё {rest}</p>}
        {comment && (
          <p className="break-words border-t pt-2 text-xs leading-snug text-muted-foreground">{comment}</p>
        )}
      </HoverCardContent>
    </HoverCard>
  );
}
