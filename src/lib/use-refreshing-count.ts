"use client";

import { useEffect, useState } from "react";

/**
 * Число (или набор чисел) для бейджей меню: начальное приходит с сервера (layout),
 * дальше перечитывается при возврате на вкладку и по событию окна `event`
 * (если экран сообщает об изменении). `off` — значение без права, постоянная ссылка.
 * Образец — `useInboxCount`.
 */
export function useRefreshingValue<T>(
  load: () => Promise<T>,
  enabled: boolean,
  initialCount: T,
  off: T,
  event?: string,
): T {
  const [count, setCount] = useState(initialCount);

  useEffect(() => {
    setCount(enabled ? initialCount : off);
    if (!enabled) return;
    let cancelled = false;
    let request = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      const current = ++request;
      try {
        const next = await load();
        if (!cancelled && request === current) setCount(next);
      } catch {
        /* Без связи оставляем последнее известное число. */
      }
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void refresh(), 150);
    };
    window.addEventListener("focus", schedule);
    if (event) window.addEventListener(event, schedule);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener("focus", schedule);
      if (event) window.removeEventListener(event, schedule);
    };
  }, [load, enabled, initialCount, off, event]);

  return enabled ? count : off;
}

export function useRefreshingCount(
  load: () => Promise<number>,
  enabled: boolean,
  initialCount: number,
  event?: string,
): number {
  return useRefreshingValue(load, enabled, initialCount, 0, event);
}
