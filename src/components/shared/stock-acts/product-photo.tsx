"use client";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

import { ProductKindIcon } from "./product-kind";

/** Фото, открытое крупно. */
export type ViewedPhoto = { url: string; name: string };

/** Фото позиции: каталог Quick Resto или загруженное вручную; без фото — значок вида. */
export function ProductPhoto({
  url,
  name,
  kind,
  className,
}: {
  url: string | null;
  name: string;
  kind?: string | null;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground",
        className,
      )}
    >
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element -- постоянный адрес /api/media с кэшем браузера
        <img src={url} alt={name} loading="lazy" className="size-full object-cover" />
      ) : (
        <ProductKindIcon kind={kind} className="size-5" />
      )}
    </span>
  );
}

/** То же фото, но нажатие открывает его крупно; без фото — просто значок. */
export function PhotoButton({
  url,
  fullUrl,
  name,
  kind,
  label = `Открыть фото: ${name}`,
  className,
  onOpen,
}: {
  url: string | null;
  /** Крупный адрес для просмотра; без него — тот же `url`. */
  fullUrl?: string | null;
  name: string;
  kind?: string | null;
  label?: string;
  className?: string;
  onOpen: (photo: ViewedPhoto) => void;
}) {
  if (!url) return <ProductPhoto url={null} name={name} kind={kind} className={className} />;
  return (
    <button
      type="button"
      className="shrink-0 cursor-zoom-in rounded-lg transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={label}
      onClick={() => onOpen({ url: fullUrl ?? url, name })}
    >
      <ProductPhoto url={url} name={name} className={className} />
    </button>
  );
}

/** Просмотр фото крупно, с названием: сверить, та ли это позиция. */
export function PhotoViewer({ photo, onClose }: { photo: ViewedPhoto | null; onClose: () => void }) {
  return (
    <Dialog open={!!photo} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-[min(92vw,720px)] gap-3 p-3">
        <DialogTitle className="break-words pl-1 pr-10 pt-1 text-base">{photo?.name ?? "Фото"}</DialogTitle>
        {photo && (
          // eslint-disable-next-line @next/next/no-img-element -- постоянный адрес /api/media
          <img src={photo.url} alt={photo.name} className="max-h-[75vh] w-full rounded-lg bg-muted object-contain" />
        )}
      </DialogContent>
    </Dialog>
  );
}
