"use client";

import { useEffect, useRef } from "react";

import type { StockActCard } from "@/lib/stock/acts/card";
import { isActInProgress } from "@/lib/stock/acts/processing";

const FAST_MS = 4_000;
const SLOW_MS = 30_000;
/** Обычно акт проводится за полминуты. Дольше — его доводит общий тик: проверяем реже. */
const FAST_FOR_MS = 3 * 60_000;

/**
 * Пока в списке есть переработка, которая проводится сама, перечитывать его: статус сменится без
 * нажатий (экран станции открыт весь день). Следующий запрос — только после ответа на прежний:
 * действия сервера идут по очереди, и наложение задержало бы сохранение формы.
 */
export function useActsProgress(acts: readonly StockActCard[], reload: () => Promise<unknown> | void) {
  const running = acts.some(isActInProgress);
  // Сорвалось — повторит тик: ждём, но не спешим.
  const retrying = acts.some((a) => a.autoPost && a.status !== "posted" && a.status !== "rejected");
  const since = useRef<number | null>(null);
  useEffect(() => {
    if (!retrying) {
      since.current = null;
      return;
    }
    since.current ??= Date.now();
    let stopped = false;
    let timer: number | undefined;
    const plan = () => {
      const fast = running && Date.now() - (since.current ?? 0) < FAST_FOR_MS;
      timer = window.setTimeout(async () => {
        if (!document.hidden) await reload();
        if (!stopped) plan();
      }, fast ? FAST_MS : SLOW_MS);
    };
    plan();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [running, retrying, reload]);
}
