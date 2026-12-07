"use client";

import { Sparkles } from "lucide-react";

import { DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { StationMedia } from "@/content/station-news/types";
import type { NewsPage } from "@/lib/workstation/news";

/**
 * Одна страница «Что нового»: сверху во всю ширину картинка или анимация, под
 * ней заголовок и объяснение; у списка мелочей вместо картинки — цветная шапка.
 */
export function StationNewsSlide({ page }: { page: NewsPage }) {
  return (
    <>
      {page.kind === "slide" ? (
        <div className="aspect-[16/10] w-full shrink-0 bg-muted">
          <Media media={page.media} base={`/station-news/${page.releaseId}/`} />
        </div>
      ) : (
        <div aria-hidden className="flex h-44 w-full shrink-0 items-center justify-center bg-gradient-to-br from-brand to-violet-700">
          <span className="flex size-20 items-center justify-center rounded-full bg-white/15">
            <Sparkles className="size-10 text-white" />
          </span>
        </div>
      )}
      <div className="flex flex-col gap-2 px-6 pt-5">
        <DialogTitle className="text-[22px]">{page.kind === "slide" ? page.title : "Ещё поправили"}</DialogTitle>
        {page.kind === "slide" ? (
          <DialogDescription className="text-base text-muted-foreground">{page.text}</DialogDescription>
        ) : (
          <DialogDescription asChild>
            <ul className="flex list-disc flex-col gap-2 pl-5 text-base">
              {page.items.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </DialogDescription>
        )}
      </div>
    </>
  );
}

function Media({ media, base }: { media: StationMedia; base: string }) {
  const className = "size-full object-cover";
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
