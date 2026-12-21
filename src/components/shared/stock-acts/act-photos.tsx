"use client";

import type { ReactNode } from "react";
import { Camera, ImagePlus, Loader2, X } from "lucide-react";

import { fileLabelFocusClass } from "@/components/ui/field-styles";
import { RequiredMark } from "@/components/ui/field";
import { MAX_PHOTOS, type ActFormPhoto } from "@/lib/stock/acts/form";
import { cn } from "@/lib/utils";
import { PhotoButton, type ViewedPhoto } from "./product-photo";

/** Фото акта — общие на все позиции. `required` — без фото акт не уйдёт (списание с телефона). */
export function ActPhotos({
  photos,
  uploading,
  required,
  error,
  disabled,
  onAdd,
  onRemove,
  onOpen,
}: {
  photos: ActFormPhoto[];
  /** Сколько фото сейчас загружается. */
  uploading: number;
  required: boolean;
  error: string | null;
  disabled: boolean;
  onAdd: (files: File[]) => void;
  onRemove: (fileId: string) => void;
  onOpen: (photo: ViewedPhoto) => void;
}) {
  const room = MAX_PHOTOS - photos.length - uploading;
  const urgent = required && photos.length === 0 && uploading === 0;
  const pick = (list: FileList | null) => {
    const files = list ? [...list].slice(0, Math.max(0, room)) : [];
    if (files.length) onAdd(files);
  };
  return (
    <div role="group" aria-label="Фото" className="space-y-2">
      <p className="text-sm font-medium leading-none">
        Фото
        {required && <RequiredMark />}
        {photos.length > 0 && <span className="ml-1.5 font-normal tabular-nums text-muted-foreground">{photos.length}</span>}
      </p>
      <ul className="flex flex-wrap items-center gap-2">
        {photos.map((p, i) => (
          <li key={p.fileId} className="relative">
            <PhotoButton url={p.url} name={`Фото ${i + 1}`} label={`Открыть фото ${i + 1}`} onOpen={onOpen} />
            <button
              type="button"
              aria-label={`Убрать фото ${i + 1}`}
              data-tip="Убрать фото"
              disabled={disabled}
              onClick={() => onRemove(p.fileId)}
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
        {room > 0 && (
          <>
            {/* Камера — только там, где она под рукой: на компьютере та же кнопка открыла бы выбор файла. */}
            <PhotoTile
              icon={<Camera />}
              label="Снять"
              capture
              urgent={urgent}
              disabled={disabled}
              className="hidden [@media(pointer:coarse)]:flex"
              onPick={pick}
            />
            <PhotoTile icon={<ImagePlus />} label={photos.length > 0 ? "Ещё" : "Выбрать"} urgent={urgent} disabled={disabled} onPick={pick} />
          </>
        )}
      </ul>
      {photos.length === 0 && uploading === 0 && !error && (
        <p className="text-xs text-muted-foreground">Можно добавить сразу несколько</p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** Плитка «добавить фото» того же размера, что и сами фото. `urgent` — без фото акт не уйдёт. */
function PhotoTile({
  icon,
  label,
  capture,
  urgent,
  disabled,
  className,
  onPick,
}: {
  icon: ReactNode;
  label: string;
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
          aria-label={capture ? "Сфотографировать" : "Выбрать фото"}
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
