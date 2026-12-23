import Link from "next/link";
import { ChevronRight } from "lucide-react";

import { ProfileSection } from "@/components/shared/profile-section";
import { ProductKindIcon } from "@/components/shared/stock-acts/product-kind";
import { Skeleton } from "@/components/ui/skeleton";
import { loadComposition, type Composition } from "@/lib/inventory/composition";
import { formatComponentQuantity } from "@/lib/stock/acts/form";

import { CATALOG_KINDS, catalogPath, type CatalogKind } from "../_lib/kinds";

/** «на 1 порцию»: у блюд Quick Resto единица — «пц». */
function perUnit(unit: string | null): string {
  if (!unit) return "На одну единицу";
  return /^(пц|порц)/i.test(unit) ? "На одну порцию" : `На 1 ${unit}`;
}

export function CompositionSkeleton() {
  return (
    <ProfileSection title="Состав">
      <div className="flex flex-col gap-3" aria-hidden>
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-9 w-full" />
        ))}
      </div>
    </ProfileSection>
  );
}

/**
 * Состав по техкарте Quick Resto. Читается отдельно от карточки (`Suspense`): пока Quick
 * Resto отвечает, остальное уже на экране, а его сбой карточку не ломает.
 */
export async function NomenclatureComposition({
  accountId,
  venueId,
  productId,
  unitName,
}: {
  accountId: string;
  venueId: string;
  productId: string;
  unitName: string | null;
}) {
  let composition: Composition;
  try {
    composition = await loadComposition({ accountId, venueId, productId });
  } catch (error) {
    console.error("[catalog] composition:", error);
    return (
      <ProfileSection title="Состав">
        <p className="text-sm text-muted-foreground">
          Не удалось прочитать техкарту в Quick Resto. Обновите страницу чуть позже
        </p>
      </ProfileSection>
    );
  }
  if (composition.kind === "none") return null;
  if (composition.lines.length === 0) {
    return (
      <ProfileSection title="Состав">
        <p className="text-sm text-muted-foreground">Техкарты в Quick Resto нет</p>
      </ProfileSection>
    );
  }
  return (
    <ProfileSection title="Состав" description={`${perUnit(unitName)}, по техкарте Quick Resto`}>
      <ul className="-mx-2 flex flex-col">
        {composition.lines.map((line) => {
          const config = line.product ? CATALOG_KINDS[line.product.kind as CatalogKind] : undefined;
          const row = (
            <>
              <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-md bg-muted text-muted-foreground">
                {line.product?.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={line.product.imageUrl} alt="" loading="lazy" className="size-full object-cover" />
                ) : (
                  <ProductKindIcon kind={line.product?.kind} className="size-4" />
                )}
              </span>
              <span className="min-w-0 flex-1 break-words text-sm">{line.name}</span>
              <span className="shrink-0 text-sm font-medium tabular-nums">
                {formatComponentQuantity(line.quantity, line.unitName)}
              </span>
            </>
          );
          return (
            <li key={line.key}>
              {config && line.product ? (
                <Link
                  href={catalogPath(config, line.product.id)}
                  className="flex min-h-11 items-center gap-3 rounded-md px-2 py-1.5 hover:bg-muted/60"
                >
                  {row}
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </Link>
              ) : (
                <div className="flex min-h-11 items-center gap-3 py-1.5 pl-2 pr-9">{row}</div>
              )}
            </li>
          );
        })}
      </ul>
    </ProfileSection>
  );
}
