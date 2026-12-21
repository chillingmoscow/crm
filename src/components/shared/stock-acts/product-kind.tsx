import { Carrot, FlaskConical, Puzzle, UtensilsCrossed, type LucideIcon } from "lucide-react";

import { PRODUCT_KIND_LABEL } from "@/lib/stock/acts/product-search";
import { cn } from "@/lib/utils";

const ICONS: Record<string, LucideIcon> = {
  ingredient: Carrot,
  semi_finished: FlaskConical,
  dish: UtensilsCrossed,
  modifier: Puzzle,
};

/**
 * Что это за позиция: значок и слово, дальше категория и единица. В каталоге бывают
 * одинаковые названия у ингредиента и блюда — по этой строке их и различают.
 */
export function ProductKindLine({
  kind,
  rest,
  className,
}: {
  kind: string | null;
  rest: Array<string | null | undefined>;
  className?: string;
}) {
  const label = kind ? PRODUCT_KIND_LABEL[kind] : undefined;
  const Icon = kind ? ICONS[kind] : undefined;
  const tail = rest.filter(Boolean).join(" · ");
  if (!label && !tail) return null;
  return (
    <span className={cn("mt-0.5 block break-words text-muted-foreground", className)}>
      {label && (
        <span className="font-medium text-foreground/80">
          {Icon && <Icon className="mr-1 inline size-3.5 align-[-2px] text-muted-foreground" aria-hidden />}
          {label}
        </span>
      )}
      {label && tail ? " · " : ""}
      {tail}
    </span>
  );
}
