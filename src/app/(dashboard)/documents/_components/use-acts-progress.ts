"use client";

import { useEffect } from "react";

import type { StockActCard } from "@/lib/stock/acts/card";
import { isActInProgress } from "@/lib/stock/acts/processing";

const EVERY_MS = 4_000;
/** Дольше не ждём: прерванный акт доведёт сервер, а список обновится при следующем открытии. */
const MAX_TRIES = 45;

/** Пока в списке есть переработка, которая проводится сама, перечитывать его: статус сменится без нажатий. */
export function useActsProgress(acts: readonly StockActCard[], reload: () => Promise<unknown> | void) {
  const busy = acts.some(isActInProgress);
  useEffect(() => {
    if (!busy) return;
    let tries = 0;
    const timer = window.setInterval(() => {
      tries += 1;
      if (tries >= MAX_TRIES) window.clearInterval(timer);
      void reload();
    }, EVERY_MS);
    return () => window.clearInterval(timer);
  }, [busy, reload]);
}
