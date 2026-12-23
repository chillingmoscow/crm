"use client";

import { ImagePlus, Maximize2 } from "lucide-react";

import { LocalDateTime } from "@/components/shared/local-date-time";
import { Money } from "@/components/shared/money";
import { formatInventoryQuantity } from "@/lib/format/amount";
import type { IngredientDetail } from "@/lib/inventory/ingredients";
import type { PrimeCostPoint } from "@/lib/inventory/ingredient-history-shared";
import { cn } from "@/lib/utils";

/** «+4,2 %» к предыдущему значению; рост себестоимости — красный, снижение — зелёный. */
function Change({ value, previous }: { value: number; previous: number | null }) {
  if (previous === null || previous <= 0) return null;
  const percent = Math.round(((value - previous) / previous) * 1000) / 10;
  if (percent === 0) return null;
  return (
    <span
      className={cn(
        "text-[13px] font-medium tabular-nums",
        percent > 0 ? "text-red-700 dark:text-red-400" : "text-green-700 dark:text-green-400",
      )}
    >
      {percent > 0 ? "+" : "−"}
      {Math.abs(percent).toLocaleString("ru-RU")} %
    </span>
  );
}

/**
 * Начало вкладки «Обзор»: крупное фото, себестоимость с её изменениями по актам и остаток.
 * `costs` пуст, если актов нет или нет права на их итоги.
 */
export function NomenclatureSummary({
  item,
  costs,
  canManage,
  onPhoto,
}: {
  item: IngredientDetail;
  costs: PrimeCostPoint[];
  canManage: boolean;
  onPhoto: () => void;
}) {
  const unit = item.measureUnitName;
  // Quick Resto сокращает порцию как «порц» или «пц».
  const costUnit = unit && /^(порц|пц)\.?$/i.test(unit) ? "порцию" : unit;
  const showPhoto = canManage || Boolean(item.imageUrl);
  return (
    <section
      aria-label="Коротко о позиции"
      className={cn("grid gap-5 rounded-[14px] border bg-card p-5", showPhoto && "sm:grid-cols-[220px_minmax(0,1fr)]")}
    >
      {showPhoto ? (
        <button
          type="button"
          onClick={onPhoto}
          aria-label={item.imageUrl ? "Открыть фото крупно" : "Загрузить фото"}
          className={cn(
            "group relative flex w-full items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground sm:aspect-square",
            // Пустая плитка на телефоне не занимает пол-экрана.
            item.imageUrl ? "aspect-[4/3]" : "h-24 sm:h-auto",
          )}
        >
          {item.imageUrl ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={item.imageUrl} alt={item.name} className="size-full object-cover" />
              <span className="absolute bottom-2 right-2 grid size-8 place-items-center rounded-md bg-background/90 text-foreground">
                <Maximize2 className="size-4" aria-hidden />
              </span>
            </>
          ) : (
            <span className="flex flex-col items-center gap-2 text-sm">
              <ImagePlus className="size-6" aria-hidden />
              Загрузить фото
            </span>
          )}
        </button>
      ) : null}

      <div className="flex min-w-0 flex-col gap-5">
        <dl className="grid grid-cols-2 gap-4">
          <div className="min-w-0 space-y-1">
            <dt className="text-[13px] text-muted-foreground">Себестоимость{costUnit ? ` за ${costUnit}` : ""}</dt>
            <dd className="text-2xl font-semibold tabular-nums">
              {item.currentPrimeCost != null ? (
                <Money value={item.currentPrimeCost} fraction="auto" />
              ) : (
                <span className="text-sm font-normal text-muted-foreground">Не указана</span>
              )}
            </dd>
          </div>
          <div className="min-w-0 space-y-1">
            <dt className="text-[13px] text-muted-foreground">Остаток</dt>
            <dd className="text-2xl font-semibold tabular-nums">
              {item.storeQuantityKg != null ? (
                formatInventoryQuantity(item.storeQuantityKg, unit)
              ) : (
                <span className="text-sm font-normal text-muted-foreground">Не указан</span>
              )}
            </dd>
            {item.stockLimit != null ? (
              <dd className="text-[13px] text-muted-foreground">
                Лимит {formatInventoryQuantity(item.stockLimit, unit)}
              </dd>
            ) : null}
          </div>
        </dl>

        {costs.length > 1 ? (
          <div className="space-y-2 border-t pt-4">
            <h3 className="text-[13px] text-muted-foreground">Как менялась себестоимость, по инвентаризациям</h3>
            <ul className="space-y-1.5">
              {costs.map((point) => (
                <li key={point.date} className="grid grid-cols-[minmax(0,1fr)_auto_4.5rem] items-baseline gap-3 text-sm">
                  <span className="text-muted-foreground">
                    <LocalDateTime value={point.date} variant="date" />
                  </span>
                  <span className="tabular-nums">
                    <Money value={point.cost} fraction="auto" />
                  </span>
                  <span className="text-right">
                    <Change value={point.cost} previous={point.previous} />
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </section>
  );
}
