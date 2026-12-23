import { Carrot, FlaskConical, Folder, Package, Puzzle, UtensilsCrossed, type LucideIcon } from "lucide-react";

import { PRODUCT_KIND_LABEL } from "@/lib/stock/acts/product-search";
import { cn } from "@/lib/utils";

/** Единственное соответствие «вид позиции → значок»: каталог, карточка, поиск и строки актов. */
export const PRODUCT_KIND_ICON: Record<string, LucideIcon> = {
  group: Folder,
  ingredient: Carrot,
  semi_finished: FlaskConical,
  dish: UtensilsCrossed,
  modifier: Puzzle,
};

/** Значок вида (как в меню «Номенклатура»): стоит там, где у позиции нет фото. Вид неизвестен — коробка. */
export function ProductKindIcon({ kind, className }: { kind: string | null | undefined; className?: string }) {
  const Icon = (kind && PRODUCT_KIND_ICON[kind]) || Package;
  return <Icon className={className} aria-hidden />;
}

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
  const tail = rest.filter(Boolean).join(" · ");
  if (!label && !tail) return null;
  return (
    <span className={cn("mt-0.5 block break-words text-muted-foreground", className)}>
      {label && (
        <span className="font-medium text-foreground/80">
          <ProductKindIcon kind={kind} className="mr-1 inline size-3.5 align-[-2px] text-muted-foreground" />
          {label}
        </span>
      )}
      {label && tail ? " · " : ""}
      {tail}
    </span>
  );
}
