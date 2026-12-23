"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Lightbulb, UserCheck, X } from "lucide-react";

import { useExitValue } from "@/hooks/use-exit-value";
import { anyLayerOpen, isEditableTarget } from "@/lib/dom/editable-target";
import {
  countTipShown,
  parseTipCounts,
  parseTipLast,
  pickTip,
  TIP_DEV_INTERVAL_KEY,
  TIP_LAST_KEY,
  TIP_TYPING_PAUSE_MS,
  tipCountsKey,
  tipPlaceOf,
  type StationTip,
  type TipNeed,
} from "@/lib/workstation/tips";

/** Как часто проверять, не пора ли подсказке. */
const CHECK_MS = 30_000;

function storageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function storageSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Хранилище закрыто (приватный режим) — подсказка просто покажется ещё раз.
  }
}

/** Только для разработки: интервал подсказок короче (мс) — `localStorage.ws_tips_dev_interval_ms`. */
function devInterval(): number | null {
  if (process.env.NODE_ENV === "production") return null;
  const n = Number(storageGet(TIP_DEV_INTERVAL_KEY));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Правый нижний угол станции под напоминаниями (на широком экране; у телефона клавиатуры нет):
 * - «А вы знали?» — карточка с подсказкой, закрывается крестиком; правило показа —
 *   `src/lib/workstation/tips.ts`;
 * - на главной и в «Резервах», пока подсказки нет, — неброское «Пришли на смену?
 *   Наберите свой ПИН». Страницы оставляют под ней место снизу (главная — в `station/page.tsx`).
 * Пока открыто окно отметки, угол пустой: ничего не всплывает поверх него.
 */
export function StationCorner({
  userId,
  features,
  checkInOpen,
}: {
  userId: string;
  features: TipNeed[];
  checkInOpen: boolean;
}) {
  const pathname = usePathname();
  const place = tipPlaceOf(pathname);
  const [tip, setTip] = useState<StationTip | null>(null);
  const shownTip = useExitValue(tip);

  const busyRef = useRef(checkInOpen);
  useEffect(() => {
    busyRef.current = checkInOpen;
  }, [checkInOpen]);

  // «Печатает»: последняя клавиша — недавно.
  const lastKey = useRef(0);
  useEffect(() => {
    const onKey = () => {
      lastKey.current = Date.now();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    if (tip) return;
    const startedAt = Date.now();
    const dev = devInterval();
    const check = () => {
      const now = Date.now();
      const busy =
        busyRef.current ||
        document.visibilityState !== "visible" ||
        now - lastKey.current < (dev ? Math.min(dev, TIP_TYPING_PAUSE_MS) : TIP_TYPING_PAUSE_MS) ||
        isEditableTarget(document.activeElement) ||
        anyLayerOpen();
      const countsKey = tipCountsKey(userId);
      const counts = parseTipCounts(storageGet(countsKey));
      const next = pickTip({
        now,
        startedAt,
        lastShownAt: parseTipLast(storageGet(TIP_LAST_KEY)),
        counts,
        place,
        busy,
        features,
        ...(dev ? { intervalMs: dev, firstDelayMs: dev } : {}),
      });
      if (!next) return;
      storageSet(TIP_LAST_KEY, String(now));
      storageSet(countsKey, JSON.stringify(countTipShown(counts, next.id)));
      setTip(next);
    };
    const timer = window.setInterval(check, dev ? Math.min(dev, CHECK_MS) : CHECK_MS);
    return () => window.clearInterval(timer);
  }, [tip, userId, place, features]);

  if (checkInOpen) return null;
  const pinHint = !shownTip && (place === "home" || place === "hall");
  if (!shownTip && !pinHint) return null;

  return (
    <div className="hidden max-w-full lg:block">
      {shownTip ? (
        <section
          role="status"
          aria-label="А вы знали?"
          data-state={tip ? "open" : "closed"}
          className="motion-float-up pointer-events-auto relative rounded-lg border bg-card p-4 pr-10 shadow-md"
        >
          <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Lightbulb className="size-3.5 text-amber-500" aria-hidden />
            А вы знали?
          </p>
          <p className="mt-1.5 text-sm leading-snug">{shownTip.text}</p>
          <button
            type="button"
            onClick={() => setTip(null)}
            aria-label="Закрыть подсказку"
            className="touch-target absolute right-2 top-2 flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-4" />
          </button>
        </section>
      ) : (
        <p className="motion-float-up flex items-center gap-1.5 rounded-md border bg-card/90 px-2.5 py-1.5 text-xs text-muted-foreground shadow-sm backdrop-blur">
          <UserCheck className="size-3.5" aria-hidden />
          Пришли на смену? Наберите свой ПИН
        </p>
      )}
    </div>
  );
}
