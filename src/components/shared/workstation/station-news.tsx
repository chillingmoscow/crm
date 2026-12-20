"use client";

import { X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type TouchEvent } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { STATION_RELEASES } from "@/content/station-news";
import { anyLayerOpen, isEditableTarget } from "@/lib/dom/editable-target";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { isNetworkOffline } from "@/lib/workstation/network";
import { loginDeck, menuDeck, parseSeen, type NewsDeck } from "@/lib/workstation/news";
import { takeNewsDue } from "@/lib/workstation/news-flag";

import { StationNewsSlide } from "./station-news-slide";

/** Сначала долетает аватар в меню, потом окно. */
const OPEN_DELAY_MS = 900;
/** Без действий окно закрывается само: следующему за стойкой чужое не нужно. */
const IDLE_MS = 2 * 60_000;
const SWIPE_PX = 50;
const IDLE_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

type Shown = { deck: NewsDeck; index: number; fromMenu: boolean };

const today = () => new Date().toLocaleDateString("en-CA");

/** Отметка просмотра. Не записалась — окно покажется ещё раз, работе это не мешает. */
function mark(ids: string[], event: "shown" | "done") {
  void createClient()
    // База берёт не больше 50 за раз; ids идут по порядку выхода — оставляем свежие.
    .rpc("station_news_mark", { p_ids: ids.slice(-50), p_event: event })
    .then(({ error }) => {
      if (error) console.warn("station_news_mark", error.message);
    });
}

/**
 * «Что нового» на станции. Само открывается только сразу после входа по ПИНу
 * (`takeNewsDue`), из меню — по `request` (растущий счётчик нажатий). Цифра
 * закрывает окно и открывает «Отметить приход»: пришедший сменщик не должен
 * разбираться с чужим окном.
 */
export function StationNews({ request, onCheckIn }: { request: number; onCheckIn: (digit: string) => void }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const [open, setOpen] = useState(false);
  const due = useRef<boolean | null>(null);
  const handled = useRef(request);
  const touch = useRef<{ x: number; y: number } | null>(null);

  const show = useCallback((deck: NewsDeck, fromMenu: boolean) => {
    setShown({ deck, index: 0, fromMenu });
    setOpen(true);
  }, []);

  useEffect(() => {
    // Флаг читается один раз на экземпляр (StrictMode запускает эффект дважды).
    due.current ??= takeNewsDue();
    if (!due.current) return;
    let cancelled = false;
    const busy = () => isNetworkOffline() || anyLayerOpen() || isEditableTarget(document.activeElement);
    const timer = window.setTimeout(async () => {
      if (busy()) return;
      const { data, error } = await createClient().rpc("station_news_state");
      const seen = error ? null : parseSeen(data);
      if (cancelled || !seen || busy()) return;
      const deck = loginDeck(STATION_RELEASES, seen, today());
      if (!deck.pages.length) return;
      due.current = false;
      show(deck, false);
      mark(deck.ids, "shown");
    }, OPEN_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [show]);

  useEffect(() => {
    if (request === handled.current) return;
    handled.current = request;
    const deck = menuDeck(STATION_RELEASES, today());
    if (deck.pages.length) show(deck, true);
  }, [request, show]);

  useEffect(() => {
    if (!open) return;
    let timer = 0;
    const arm = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setOpen(false), IDLE_MS);
    };
    arm();
    IDLE_EVENTS.forEach((e) => window.addEventListener(e, arm, true));
    return () => {
      window.clearTimeout(timer);
      IDLE_EVENTS.forEach((e) => window.removeEventListener(e, arm, true));
    };
  }, [open]);

  if (!shown) return null;
  const { deck, index, fromMenu } = shown;
  const last = deck.pages.length - 1;
  const onLast = index === last;

  const go = (next: number) => {
    if (next < 0 || next > last || next === index) return;
    // Долистали до конца — досмотрено, как бы окно потом ни закрыли.
    if (next === last) mark(deck.ids, "done");
    setShown({ ...shown, index: next });
  };
  const finish = () => {
    // Единственный слайд досмотрен только по «Понятно».
    if (last === 0) mark(deck.ids, "done");
    setOpen(false);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    if (/^\d$/.test(e.key)) {
      e.preventDefault();
      setOpen(false);
      // Отметку открываем после этого нажатия: иначе её окно успевает подписаться
      // на то же событие, и цифра набирается дважды.
      const digit = e.key;
      window.setTimeout(() => onCheckIn(digit), 0);
    } else if (e.key === "ArrowRight") go(index + 1);
    else if (e.key === "ArrowLeft") go(index - 1);
  };
  const onTouchEnd = (e: TouchEvent) => {
    const from = touch.current;
    if (!from) return;
    touch.current = null;
    const dx = e.changedTouches[0].clientX - from.x;
    const dy = e.changedTouches[0].clientY - from.y;
    // Прокрутка текста с уводом вбок — не листание.
    if (Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.5) go(index + (dx < 0 ? 1 : -1));
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        hideClose
        className="flex max-h-[calc(100dvh-2rem)] max-w-[min(640px,calc(100vw-1rem))] flex-col gap-0 overflow-hidden rounded-xl p-0"
        onInteractOutside={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onKeyDown={onKeyDown}
      >
        <span className="pointer-events-none absolute left-4 top-4 z-10 rounded-full bg-black/45 px-3 py-1 text-xs font-semibold text-white backdrop-blur">
          Что нового
        </span>
        <DialogClose
          aria-label="Закрыть"
          className="touch-target absolute right-3 top-3 z-10 flex size-8 items-center justify-center rounded-full bg-black/45 text-white outline-none backdrop-blur transition-colors hover:bg-black/65 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-4" />
        </DialogClose>
        <div
          key={index}
          className="motion-step-in min-h-0 flex-1 overflow-y-auto pb-4"
          onTouchStart={(e) => {
            touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
          }}
          onTouchEnd={onTouchEnd}
        >
          <StationNewsSlide page={deck.pages[index]} />
        </div>
        {last > 0 && (
          <div role="img" aria-label={`Слайд ${index + 1} из ${last + 1}`} className="flex flex-wrap justify-center gap-1.5">
            {deck.pages.map((_, i) => (
              <span key={i} className={cn("size-1.5 rounded-full transition-colors", i === index ? "bg-brand" : "bg-border")} />
            ))}
          </div>
        )}
        <div className="flex items-center gap-2 px-6 pb-5 pt-3">
          {!onLast && (
            <Button type="button" variant="ghost" className="-ml-2" onClick={() => setOpen(false)}>
              {fromMenu ? "Закрыть" : "Позже"}
            </Button>
          )}
          <div className="ml-auto flex gap-2">
            {index > 0 && (
              <Button type="button" variant="outline" onClick={() => go(index - 1)}>
                Назад
              </Button>
            )}
            <Button type="button" onClick={onLast ? finish : () => go(index + 1)}>
              {onLast ? "Понятно" : "Дальше"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
