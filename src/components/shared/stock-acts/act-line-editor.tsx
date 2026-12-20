"use client";

import { useId } from "react";
import { AlertTriangle, Camera, ImagePlus, Loader2, Trash2, X } from "lucide-react";

import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, RequiredMark } from "@/components/ui/field";
import { fileLabelFocusClass } from "@/components/ui/field-styles";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { ProductPhoto, ProductPicker } from "./product-picker";

/**
 * Строка акта: позиция (поиск с фото), количество в единице позиции, причина (только
 * видимые), «По моей вине», фото с камеры или из файла. У приготовления — что получилось
 * (только полуфабрикаты и порционные блюда) и сколько, без причины и «по моей вине», фото
 * по желанию; под количеством — что спишется по техкарте. Чего не хватает для отправки,
 * форма пишет одной строкой у кнопки «Отправить».
 */
export function ActLineEditor({
  index,
  kind,
  line,
  venueId,
  composition,
  onRecompute,
  reasons,
  reasonsLoading,
  uploading,
  photoError,
  disabled,
  canRemove,
  onChange,
  onRemove,
  onAddPhotos,
}: {
  index: number;
  kind: ActKind;
  line: ActFormLine;
  venueId: string;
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
  canRemove: boolean;
  onChange: (next: ActFormLine) => void;
  onRemove: () => void;
  onAddPhotos: (files: File[]) => void;
}) {
  const id = useId();
  const cooking = kind === "cooking";
  const reason = reasons.find((r) => r.externalId === line.reasonExternalId) ?? null;
  const photoRequired = reason?.photoRequired ?? false;
  const unit = line.product?.unitName ?? null;
  const roomForPhotos = MAX_PHOTOS_PER_LINE - line.photos.length - uploading;

  const pickFiles = (list: FileList | null) => {
    const files = list ? [...list].slice(0, Math.max(0, roomForPhotos)) : [];
    if (files.length) onAddPhotos(files);
  };
  const fileButton = cn(buttonVariants({ variant: "outline", size: "sm" }), fileLabelFocusClass, "cursor-pointer");

  return (
    <section aria-label={`Позиция ${index + 1}`} className="space-y-4 py-5 first:pt-0 last:pb-0">
      <header className="flex items-center justify-between gap-3">
        <h3 className="text-base font-semibold leading-snug">Позиция {index + 1}</h3>
        {canRemove && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="touch-target size-8 text-destructive hover:text-destructive"
            aria-label={`Убрать позицию ${index + 1}`}
            data-tip="Убрать позицию"
            disabled={disabled}
            onClick={onRemove}
          >
            <Trash2 />
          </Button>
        )}
      </header>

      {line.product ? (
        <div className="flex min-w-0 items-center gap-3">
          <ProductPhoto url={line.product.photoUrl} name={line.product.name} />
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm font-medium">{line.product.name}</p>
            <p className="text-[13px] text-muted-foreground">
              {[line.product.groupName, line.product.unitName].filter(Boolean).join(" · ") || "Без категории"}
            </p>
          </div>
          <button
            type="button"
            className="shrink-0 text-[13px] text-brand disabled:opacity-50"
            disabled={disabled}
            onClick={() => onChange({ ...line, product: null })}
          >
            Изменить
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          <ProductPicker
            venueId={venueId}
            mode={kind}
            disabled={disabled}
            onPick={(product) => onChange({ ...line, product })}
          />
        </div>
      )}

      <Field
        label="Количество"
        required
        hint={quantityHint(unit) ?? undefined}
      >
        {(control) => (
          <div className="flex items-center gap-3">
            <Input
              {...control}
              aria-required
              inputMode="decimal"
              autoComplete="off"
              enterKeyHint="done"
              value={line.quantity}
              disabled={disabled}
              onChange={(e) => onChange({ ...line, quantity: e.target.value.slice(0, 12) })}
              className="w-32 tabular-nums"
            />
            <span className="min-w-0 text-sm text-muted-foreground">{unit ?? "—"}</span>
          </div>
        )}
      </Field>

      {cooking ? (
        composition && <CookingComposition composition={composition} disabled={disabled} onRecompute={onRecompute} />
      ) : (
        <>
          <Field
            label="Причина"
            required
          >
            {(control) => (
              <OptionSelect
                {...control}
                aria-required
                value={line.reasonExternalId === null ? "" : String(line.reasonExternalId)}
                onValueChange={(v) => onChange({ ...line, reasonExternalId: v ? Number(v) : null })}
                placeholder={reasonsLoading ? "Загружаем причины…" : "Выберите причину"}
                disabled={disabled || reasonsLoading || reasons.length === 0}
                options={reasons.map((r) => ({ value: String(r.externalId), label: r.title }))}
              />
            )}
          </Field>

          <label className="flex min-h-10 cursor-pointer items-center gap-3 text-sm">
            <Checkbox
              checked={line.myFault}
              disabled={disabled}
              onCheckedChange={(v) => onChange({ ...line, myFault: v === true })}
            />
            По моей вине
          </label>
        </>
      )}

      <div className="space-y-2">
        <Label id={`${id}-photos`}>
          Фото
          {photoRequired && <RequiredMark />}
        </Label>
        {(line.photos.length > 0 || uploading > 0) && (
          <ul className="flex flex-wrap gap-2" aria-labelledby={`${id}-photos`}>
            {line.photos.map((p, i) => (
              <li key={p.fileId} className="relative">
                {/* eslint-disable-next-line @next/next/no-img-element -- постоянный адрес /api/media */}
                <img src={p.url} alt={`Фото ${i + 1}`} className="size-16 rounded-lg bg-muted object-cover" />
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
                className="flex size-16 items-center justify-center rounded-lg bg-muted text-muted-foreground"
                aria-label="Фото загружается"
              >
                <Loader2 className="size-4 animate-spin" />
              </li>
            ))}
          </ul>
        )}
        {roomForPhotos > 0 && (
          <div className="flex flex-wrap gap-2">
            <label className={fileButton}>
              <Camera />
              Сфотографировать
              <input
                type="file"
                accept="image/*"
                capture="environment"
                className="sr-only"
                disabled={disabled}
                onChange={(e) => {
                  pickFiles(e.target.files);
                  e.target.value = "";
                }}
              />
            </label>
            <label className={fileButton}>
              <ImagePlus />
              Выбрать фото
              <input
                type="file"
                accept="image/*"
                multiple
                className="sr-only"
                disabled={disabled}
                onChange={(e) => {
                  pickFiles(e.target.files);
                  e.target.value = "";
                }}
              />
            </label>
          </div>
        )}
        {photoError && (
          <p role="alert" className="text-xs text-destructive">{photoError}</p>
        )}
      </div>
    </section>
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
