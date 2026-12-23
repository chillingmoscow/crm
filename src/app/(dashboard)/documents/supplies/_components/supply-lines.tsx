"use client";

import { useEffect, useRef } from "react";
import { Trash2 } from "lucide-react";

import { ProductKindLine } from "@/components/shared/stock-acts/product-kind";
import { PhotoButton, type ViewedPhoto } from "@/components/shared/stock-acts/product-photo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { OptionSelect } from "@/components/ui/option-select";
import { parseActQuantity, quantityHint } from "@/lib/stock/acts/form";
import { lineAmountCents, type SupplyFormLine } from "@/lib/stock/acts/supply-form";
import { unitPriceText, vatLabel } from "@/lib/stock/acts/supply-money";
import { cn } from "@/lib/utils";

/**
 * Позиция накладной: количество, сумма с НДС и ставка в один ряд, цена за единицу — под суммой.
 * Enter ведёт дальше: количество → сумма → поиск следующей позиции (`onDone`).
 */
export function SupplyLineEditor({
  line,
  rate,
  rates,
  disabled,
  focusQuantity,
  onChange,
  onRemove,
  onDone,
  onOpenPhoto,
}: {
  line: SupplyFormLine;
  /** Ставка всей накладной; null — ещё не выбрана. */
  rate: number | null;
  rates: number[];
  disabled: boolean;
  /** Строку только что добавили: курсор — в количестве. */
  focusQuantity: boolean;
  onChange: (next: SupplyFormLine) => void;
  onRemove: () => void;
  onDone: () => void;
  onOpenPhoto: (photo: ViewedPhoto) => void;
}) {
  const { product } = line;
  const unit = product.unitName;
  const quantityRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusQuantity) quantityRef.current?.focus({ preventScroll: true });
    // Только при появлении строки: дальше курсором распоряжается человек.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const price = unitPriceText(lineAmountCents(line), parseActQuantity(line.quantity), unit);
  const hint = quantityHint(unit, line.quantity);
  const vat = line.vatRate ?? rate;
  const onEnter = (next: () => void) => (e: React.KeyboardEvent) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    next();
  };

  return (
    <li aria-label={product.name} className="motion-rise space-y-2 py-3 first:pt-0">
      <div className="flex min-w-0 items-start gap-3">
        <PhotoButton
          url={product.photoUrl}
          fullUrl={product.photoFullUrl}
          name={product.name}
          kind={product.kind}
          className="size-9 rounded-md"
          onOpen={onOpenPhoto}
        />
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-medium">{product.name}</p>
          {product.groupName && <ProductKindLine kind={null} rest={[product.groupName]} className="text-xs" />}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="touch-target size-8 shrink-0 text-muted-foreground"
          aria-label={`Убрать: ${product.name}`}
          data-tip="Убрать позицию"
          disabled={disabled}
          onClick={onRemove}
        >
          <Trash2 />
        </Button>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_6.75rem] gap-x-2 gap-y-1">
        <div className="relative">
          <Input
            ref={quantityRef}
            aria-label={`Количество: ${product.name}${unit ? `, ${unit}` : ""}`}
            aria-required
            inputMode="decimal"
            autoComplete="off"
            enterKeyHint="next"
            placeholder="0"
            value={line.quantity}
            disabled={disabled}
            onChange={(e) => onChange({ ...line, quantity: e.target.value.slice(0, 12) })}
            onKeyDown={onEnter(() => amountRef.current?.focus())}
            className={cn("text-right font-medium tabular-nums", (unit ?? "").length > 3 ? "pr-12" : "pr-9")}
          />
          <span className="pointer-events-none absolute inset-y-0 right-2.5 flex max-w-9 items-center truncate text-sm text-muted-foreground">
            {unit ?? "ед."}
          </span>
        </div>
        <div className="relative">
          <Input
            ref={amountRef}
            aria-label={`Сумма с НДС: ${product.name}, ₽`}
            aria-required
            inputMode="decimal"
            autoComplete="off"
            enterKeyHint="next"
            placeholder="0,00"
            value={line.amount}
            disabled={disabled}
            onChange={(e) => onChange({ ...line, amount: e.target.value.slice(0, 16) })}
            onKeyDown={onEnter(onDone)}
            className="pr-7 text-right font-medium tabular-nums"
          />
          <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-sm text-muted-foreground">
            ₽
          </span>
        </div>
        <OptionSelect
          aria-label={`НДС: ${product.name}`}
          value={vat === null ? "" : String(vat)}
          placeholder="НДС"
          disabled={disabled}
          onValueChange={(v) => onChange({ ...line, vatRate: Number(v) === rate ? null : Number(v) })}
          options={rates.map((r) => ({ value: String(r), label: vatLabel(r) }))}
        />
        <p className="text-right text-xs tabular-nums text-muted-foreground">{hint}</p>
        <p className="text-right text-xs tabular-nums text-muted-foreground">{price}</p>
      </div>
    </li>
  );
}
