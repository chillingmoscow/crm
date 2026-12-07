"use client";

import { DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { StationMedia } from "@/content/station-news/types";
import type { NewsPage } from "@/lib/workstation/news";

/** Одна страница «Что нового»: картинка или анимация и объяснение, либо список мелочей. */
export function StationNewsSlide({ page }: { page: NewsPage }) {
  if (page.kind === "minor") {
    return (
      <div className="flex flex-col gap-3">
        <DialogTitle className="pr-8">Ещё поправили</DialogTitle>
        <DialogDescription asChild>
          <ul className="flex list-disc flex-col gap-2 pl-5 text-foreground">
            {page.items.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </DialogDescription>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {page.media && (
        // Отступ сверху — под крестик окна.
        <div className="mt-6 aspect-[16/10] w-full shrink-0 overflow-hidden rounded-lg border bg-muted">
          <Media media={page.media} base={`/station-news/${page.releaseId}/`} />
        </div>
      )}
      <DialogTitle className={page.media ? undefined : "pr-8"}>{page.title}</DialogTitle>
      <DialogDescription className="text-foreground">{page.text}</DialogDescription>
    </div>
  );
}

function Media({ media, base }: { media: StationMedia; base: string }) {
  const className = "size-full object-contain";
  const still = media.type === "image" ? media.src : media.poster;
  // Окно открывается только в браузере: настройку движения можно читать сразу.
  const moving = media.type === "video" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!moving) {
    // eslint-disable-next-line @next/next/no-img-element -- готовый WebP из public/, оптимизатор не нужен
    return <img src={base + still} alt={media.alt} className={className} />;
  }
  return (
    <video
      src={base + media.src}
      poster={base + still}
      aria-label={media.alt}
      className={className}
      autoPlay
      loop
      muted
      playsInline
    />
  );
}
