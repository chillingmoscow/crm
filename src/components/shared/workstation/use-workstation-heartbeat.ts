"use client";

import { useEffect, useRef } from "react";

const INTERVAL_MS = 60_000;

/**
 * Сигнал присутствия рабочей станции: раз в минуту и при возврате на вкладку.
 * Заодно меняет ключ станции. Запрос всегда один: параллельные запросы со
 * сменой ключа выглядели бы для базы как копия ключа.
 *
 * Временный сбой (сеть, 5xx) игнорируется — повтор на следующем тике. Если
 * станцию не узнали, заблокировали или отозвали — уходим на /workstation.
 */
export function useWorkstationHeartbeat(): void {
  const inFlight = useRef(false);

  useEffect(() => {
    let cancelled = false;

    async function beat() {
      if (inFlight.current || cancelled) return;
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
        }
      } catch {
        // сеть пропала — повторим на следующем тике
      } finally {
        inFlight.current = false;
      }
    }

    const onVisible = () => {
      if (document.visibilityState === "visible") void beat();
    };
    const timer = window.setInterval(() => void beat(), INTERVAL_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
}
