"use client";

import { useEffect, useRef } from "react";
import { AlertTriangle, Loader2, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  componentShort,
  COOKING_ISSUE_TEXT,
  formatComponentQuantity,
  PREVIEW_PENDING_TEXT,
  lineQuantity,
  quantityHint,
  type ActFormLine,
  type SheetKind,
  type CookingLinePreview,
} from "@/lib/stock/acts/form";
import { cn } from "@/lib/utils";
import { formatSmall, smallUnit } from "@/lib/stock/acts/processing";
import { ProductKindLine } from "./product-kind";
import { PhotoButton, type ViewedPhoto } from "./product-photo";

/**
 * Строка акта, как в чеке: фото и название, справа — сколько, единица прямо в поле. У
 * приготовления ниже — что спишется по техкарте, у переработки — граммы и остаток склада
 * «откуда». Причина и фото — на весь акт, в форме.
 * Позицию не меняют: убирают строку и находят другую.
 */
export function ActLineEditor({
  kind,
  line,
  composition,
  stock,
  onRecompute,
  disabled,
  focusQuantity,
  onChange,
  onRemove,
  onOpenPhoto,
}: {
  kind: SheetKind;
  line: ActFormLine;
  /** Состав приготовления по техкарте: посчитан, считается (`pending`) или нечего показать. */
  composition: CookingLinePreview | "pending" | null;
  /** Переработка: сколько на складе «откуда»; null — неизвестно или не про неё. */
  stock: number | null;
  /** Посчитать состав заново (после отказа строки: техкарту могли поправить). */
  onRecompute: () => void;
  disabled: boolean;
  /** Строку только что добавили: курсор — в количестве, число выделено. */
  focusQuantity: boolean;
  onChange: (next: ActFormLine) => void;
  onRemove: () => void;
  onOpenPhoto: (photo: ViewedPhoto) => void;
}) {
  const name = line.product?.name ?? "Позиция";
  const small = kind === "processing" ? smallUnit(line.product?.unitName ?? null) : null;
  const unit = small?.label ?? line.product?.unitName ?? null;
  const hint = kind === "processing" ? null : quantityHint(unit, line.quantity);
  const quantity = lineQuantity(kind, line);
  const short = stock !== null && quantity !== null && quantity > stock;

  const quantityRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!focusQuantity) return;
    quantityRef.current?.focus({ preventScroll: true });
    quantityRef.current?.select();
    // Только при появлении строки: дальше курсором распоряжается человек.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <li aria-label={name} className="motion-rise space-y-3 py-3 first:pt-0">
      <div className="flex min-w-0 items-start gap-3">
        {/* В переработке десятки табаков, и фото у них обычно нет: заглушки только съели бы ширину. */}
        {(kind !== "processing" || line.product?.photoUrl) && (
          <PhotoButton
            url={line.product?.photoUrl ?? null}
            fullUrl={line.product?.photoFullUrl}
            name={name}
            kind={line.product?.kind}
            className="size-12"
            onOpen={onOpenPhoto}
          />
        )}
        <div className="min-w-0 flex-1 pt-0.5">
          <p className="break-words text-sm font-medium">{name}</p>
          {kind !== "processing" ? (
            <ProductKindLine kind={line.product?.kind ?? null} rest={[line.product?.groupName]} className="text-xs" />
          ) : (
            stock !== null && (
              <p
                className={cn(
                  "mt-0.5 flex items-start gap-1 text-[13px] tabular-nums",
                  short ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground",
                )}
              >
                {short && <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />}
                На складе {short ? "только " : ""}
                {formatSmall(stock, line.product?.unitName ?? null)}
              </p>
            )
          )}
        </div>
        {/* На телефоне корзина под количеством, иначе названию не хватает ширины. */}
        <div className="grid shrink-0 grid-cols-[1fr_auto] items-center gap-x-1 gap-y-0.5">
          <div className="relative col-span-2 sm:col-span-1">
            <Input
              ref={quantityRef}
              aria-label={`Количество: ${name}${unit ? `, ${unit}` : ""}`}
              aria-required
              inputMode={small ? "numeric" : "decimal"}
              autoComplete="off"
              enterKeyHint="done"
              placeholder="0"
              value={line.quantity}
              disabled={disabled}
              onChange={(e) => onChange({ ...line, quantity: e.target.value.slice(0, 12) })}
              className={cn("w-28 text-right font-medium tabular-nums", (unit ?? "").length > 3 ? "pr-14" : "pr-10")}
            />
            <span className="pointer-events-none absolute inset-y-0 right-3 flex max-w-10 items-center truncate text-sm text-muted-foreground">
              {unit ?? "ед."}
            </span>
          </div>
          <p className="col-start-1 row-start-2 text-right text-xs tabular-nums text-muted-foreground">{hint}</p>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="touch-target col-start-2 row-start-2 size-8 text-muted-foreground hover:text-destructive sm:row-start-1 sm:size-9"
            aria-label={`Убрать позицию: ${name}`}
            data-tip="Убрать позицию"
            disabled={disabled}
            onClick={onRemove}
          >
            <Trash2 />
          </Button>
        </div>
      </div>
      {kind === "cooking" && composition && (
        <CookingComposition composition={composition} disabled={disabled} onRecompute={onRecompute} />
      )}
    </li>
  );
}

/**
 * «Спишется по техкарте:» — компоненты с количеством в своей единице. Если на складе меньше,
 * чем спишется, у компонента жёлтая пометка с остатком: отправить и провести это не мешает.
 * Отказ строки (нет техкарты, не связана с Quick Resto, нельзя приготовить) — красным, с
 * «Пересчитать»: техкарту или номенклатуру могли поправить, пока форма открыта.
 */
function CookingComposition({
  composition,
  disabled,
  onRecompute,
}: {
  composition: CookingLinePreview | "pending";
  disabled: boolean;
  onRecompute: () => void;
}) {
  if (composition === "pending")
    return (
      <p role="status" className="flex items-center gap-2 text-[13px] text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        {PREVIEW_PENDING_TEXT}
      </p>
    );
  if (composition.issue)
    return (
      <div role="alert" className="flex items-start gap-2 text-[13px] text-destructive">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
        <p className="flex min-w-0 flex-wrap items-center gap-x-2">
          <span>{COOKING_ISSUE_TEXT[composition.issue]}</span>
          <button
            type="button"
            className="text-brand hover:underline disabled:opacity-50"
            disabled={disabled}
            onClick={onRecompute}
          >
            Пересчитать
          </button>
        </p>
      </div>
    );
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <p className="text-[13px] text-muted-foreground">Спишется по техкарте:</p>
      <ul className="space-y-1.5">
        {composition.components.map((c, i) => {
          const short = componentShort(c);
          return (
            <li key={`${c.name}-${i}`} className="flex min-w-0 items-start justify-between gap-3 text-sm">
              <span className="min-w-0 break-words">{c.name}</span>
              <span className="shrink-0 text-right tabular-nums">
                {formatComponentQuantity(c.quantity, c.unitName)}
                {short && (
                  <span className="flex items-center justify-end gap-1 text-[13px] text-amber-700 dark:text-amber-400">
                    <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                    на складе {formatComponentQuantity(c.storeQuantity, c.unitName)}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
