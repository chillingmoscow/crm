"use client";

import { useEffect, useRef } from "react";

import { isNetworkOffline, onReconnect, reportNetworkFailure } from "@/lib/workstation/network";

const INTERVAL_MS = 60_000;
/** Возврат на вкладку не чаще раза в 10 с: переключения вкладок не плодят запросы. */
const VISIBLE_MIN_GAP_MS = 10_000;

/**
 * Сигнал присутствия рабочей станции: раз в минуту и при возврате на вкладку.
 * Заодно меняет ключ станции. Запрос всегда один: параллельные запросы со
 * сменой ключа выглядели бы для базы как копия ключа.
 *
 * Временный сбой (сеть, 5xx) игнорируется — повтор на следующем тике. Без связи
 * (`network.ts`) сигнал не шлём и вход не трогаем: ключ станции в cookie остаётся
 * прежним, а база принимает его и через час (смена ключа — только по ответу на
 * сигнал, `workstation_touch`); связь вернулась — сигнал уходит сразу. Если
 * станцию не узнали, заблокировали или отозвали, или вход станции закончился
 * (`ended`) — уходим на /workstation.
 */
export function useWorkstationHeartbeat(): void {
  const inFlight = useRef(false);
  const lastDone = useRef(0);

  useEffect(() => {
    let cancelled = false;

    async function beat() {
      if (inFlight.current || cancelled || isNetworkOffline()) return;
      inFlight.current = true;
      try {
        const res = await fetch("/api/workstation/heartbeat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
          cache: "no-store",
        });
        if (cancelled || !res.ok) return;
        const body: unknown = await res.json().catch(() => null);
        const status = body && typeof body === "object" ? (body as { status?: unknown }).status : null;
        if (status === "blocked" || status === "revoked" || status === "unknown") {
          if (window.location.pathname === "/workstation") window.location.reload();
          else window.location.assign("/workstation");
        } else if (status === "ended" && window.location.pathname !== "/workstation") {
          // Вход станции закончился, а ключ верный: экран станции закроет остаток
          // как конец дня. На самом экране ПИНа остаток закрывает он сам — без перезагрузки.
          window.location.assign("/workstation");
        }
      } catch {
        // сеть пропала — повторим на следующем тике; станция проверит связь
        reportNetworkFailure();
      } finally {
        inFlight.current = false;
        lastDone.current = Date.now();
      }
    }

    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastDone.current < VISIBLE_MIN_GAP_MS) return;
      void beat();
    };
    // Скрытая вкладка не стучится: при возврате на неё сработает onVisible.
    const timer = window.setInterval(() => {
      if (!document.hidden) void beat();
    }, INTERVAL_MS);
    document.addEventListener("visibilitychange", onVisible);
    const offReconnect = onReconnect(() => void beat());
    return () => {
      cancelled = true;
      offReconnect();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
}
