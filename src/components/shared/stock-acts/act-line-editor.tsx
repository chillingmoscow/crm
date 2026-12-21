"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { AlertTriangle, Camera, ImagePlus, Loader2, Trash2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { fileLabelFocusClass } from "@/components/ui/field-styles";
import { Input } from "@/components/ui/input";
import { OptionSelect } from "@/components/ui/option-select";
import {
  componentShort,
  COOKING_ISSUE_TEXT,
  formatComponentQuantity,
  MAX_PHOTOS_PER_LINE,
  PREVIEW_PENDING_TEXT,
  quantityHint,
  type ActFormLine,
  type ActFormReason,
  type ActKind,
  type CookingLinePreview,
} from "@/lib/stock/acts/form";
import { cn } from "@/lib/utils";
import { ProductPhoto } from "./product-picker";

/**
 * Строка акта, как в чеке: фото и название, справа — сколько, единица прямо в поле. Ниже —
 * причина, фото и «По моей вине». У приготовления причины нет, вместо неё — что спишется по
 * техкарте. Позицию не меняют: убирают строку и находят другую. Чего не хватает для
 * отправки, форма пишет одной строкой у кнопки «Отправить».
 */
export function ActLineEditor({
  kind,
  line,
  composition,
  onRecompute,
  reasons,
  reasonsLoading,
  uploading,
  photoError,
  disabled,
  focusQuantity,
  onChange,
  onRemove,
  onAddPhotos,
}: {
  kind: ActKind;
  line: ActFormLine;
  /** Состав приготовления по техкарте: посчитан, считается (`pending`) или нечего показать. */
  composition: CookingLinePreview | "pending" | null;
  /** Посчитать состав заново (после отказа строки: техкарту могли поправить). */
  onRecompute: () => void;
  reasons: ActFormReason[];
  reasonsLoading: boolean;
  /** Сколько фото строки сейчас загружается. */
  uploading: number;
  photoError: string | null;
  disabled: boolean;
  /** Строку только что добавили: курсор — в количестве, число выделено. */
  focusQuantity: boolean;
  onChange: (next: ActFormLine) => void;
  onRemove: () => void;
  onAddPhotos: (files: File[]) => void;
}) {
  const cooking = kind === "cooking";
  const name = line.product?.name ?? "Позиция";
  const unit = line.product?.unitName ?? null;
  const reason = reasons.find((r) => r.externalId === line.reasonExternalId) ?? null;
  const photoRequired = reason?.photoRequired ?? false;
  const roomForPhotos = MAX_PHOTOS_PER_LINE - line.photos.length - uploading;
  const hint = quantityHint(unit, line.quantity);

  const quantityRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!focusQuantity) return;
    quantityRef.current?.focus({ preventScroll: true });
    quantityRef.current?.select();
    // Только при появлении строки: дальше курсором распоряжается человек.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickFiles = (list: FileList | null) => {
    const files = list ? [...list].slice(0, Math.max(0, roomForPhotos)) : [];
    if (files.length) onAddPhotos(files);
  };

  return (
    <li aria-label={name} className="motion-rise space-y-3 py-4 first:pt-0">
      <div className="flex min-w-0 items-start gap-3">
        <ProductPhoto url={line.product?.photoUrl ?? null} name={name} className="size-12" />
        <div className="min-w-0 flex-1 pt-0.5">
          <p className="break-words text-sm font-medium">{name}</p>
          {line.product?.groupName && (
            <p className="break-words text-xs text-muted-foreground">{line.product.groupName}</p>
          )}
        </div>
        <div className="shrink-0">
          <div className="relative">
            <Input
              ref={quantityRef}
              aria-label={`Количество: ${name}${unit ? `, ${unit}` : ""}`}
              aria-required
              inputMode="decimal"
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
          {hint && <p className="mt-1 text-right text-xs tabular-nums text-muted-foreground">{hint}</p>}
        </div>
      </div>

      {cooking
        ? composition && <CookingComposition composition={composition} disabled={disabled} onRecompute={onRecompute} />
        : (
          <OptionSelect
            aria-label={`Причина: ${name}`}
            aria-required
            value={line.reasonExternalId === null ? "" : String(line.reasonExternalId)}
            onValueChange={(v) => onChange({ ...line, reasonExternalId: v ? Number(v) : null })}
            placeholder={reasonsLoading ? "Загружаем причины…" : "Выберите причину"}
            disabled={disabled || reasonsLoading || reasons.length === 0}
            options={reasons.map((r) => ({ value: String(r.externalId), label: r.title }))}
          />
        )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <ul className="flex flex-wrap items-center gap-2" aria-label={`Фото: ${name}`}>
          {line.photos.map((p, i) => (
            <li key={p.fileId} className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element -- постоянный адрес /api/media */}
              <img src={p.url} alt={`Фото ${i + 1}`} className="size-14 rounded-lg bg-muted object-cover" />
              <button
                type="button"
                aria-label={`Убрать фото ${i + 1}`}
                data-tip="Убрать фото"
                disabled={disabled}
                onClick={() => onChange({ ...line, photos: line.photos.filter((x) => x.fileId !== p.fileId) })}
                className="touch-target absolute -right-1.5 -top-1.5 flex size-6 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm transition-colors hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </li>
          ))}
          {Array.from({ length: uploading }, (_, i) => (
            <li
              key={`up-${i}`}
              className="flex size-14 items-center justify-center rounded-lg bg-muted text-muted-foreground"
              aria-label="Фото загружается"
            >
              <Loader2 className="size-4 animate-spin" />
            </li>
          ))}
          {roomForPhotos > 0 && (
            <>
              {/* Камера — только там, где она под рукой: на компьютере та же кнопка открыла бы выбор файла. */}
              <PhotoTile
                icon={<Camera />}
                label="Снять"
                name={name}
                capture
                urgent={photoRequired && line.photos.length === 0 && uploading === 0}
                disabled={disabled}
                className="hidden [@media(pointer:coarse)]:flex"
                onPick={pickFiles}
              />
              <PhotoTile
                icon={<ImagePlus />}
                label="Фото"
                name={name}
                urgent={photoRequired && line.photos.length === 0 && uploading === 0}
                disabled={disabled}
                onPick={pickFiles}
              />
            </>
          )}
        </ul>
        {/* Отметка и корзина переносятся вместе: с фото они не помещаются в строку на телефоне. */}
        <div className={cn("flex flex-1 items-center gap-2", !cooking && "min-w-44")}>
          {!cooking && (
            <label className="flex min-h-10 cursor-pointer items-center gap-2.5 text-sm">
              <Checkbox
                checked={line.myFault}
                disabled={disabled}
                onCheckedChange={(v) => onChange({ ...line, myFault: v === true })}
              />
              По моей вине
            </label>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="touch-target ml-auto size-9 shrink-0 text-muted-foreground hover:text-destructive"
            aria-label={`Убрать позицию: ${name}`}
            data-tip="Убрать позицию"
            disabled={disabled}
            onClick={onRemove}
          >
            <Trash2 />
          </Button>
        </div>
      </div>
      {photoError && (
        <p role="alert" className="text-xs text-destructive">
          {photoError}
        </p>
      )}
    </li>
  );
}

/** Плитка «добавить фото» того же размера, что и сами фото. `urgent` — без фото акт не уйдёт. */
function PhotoTile({
  icon,
  label,
  name,
  capture,
  urgent,
  disabled,
  className,
  onPick,
}: {
  icon: ReactNode;
  label: string;
  name: string;
  capture?: boolean;
  urgent: boolean;
  disabled: boolean;
  className?: string;
  onPick: (files: FileList | null) => void;
}) {
  return (
    <li className={cn("flex", className)}>
      <label
        className={cn(
          fileLabelFocusClass,
          "flex size-14 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed text-[11px] leading-none transition-colors duration-200 [&_svg]:size-4",
          urgent
            ? "border-brand/40 bg-brand/5 text-brand hover:bg-brand/10"
            : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
          disabled && "pointer-events-none opacity-50",
        )}
      >
        {icon}
        {label}
        <input
          type="file"
          accept="image/*"
          aria-label={`${capture ? "Сфотографировать" : "Выбрать фото"}: ${name}`}
          {...(capture ? { capture: "environment" as const } : { multiple: true })}
          className="sr-only"
          disabled={disabled}
          onChange={(e) => {
            onPick(e.target.files);
            e.target.value = "";
          }}
        />
      </label>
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
