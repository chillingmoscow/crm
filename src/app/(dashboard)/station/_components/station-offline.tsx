"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { OfflineBanner } from "@/components/shared/workstation/offline-banner";
import { useStationNetworkOffline } from "@/components/shared/workstation/workstation-mode";
import { OFFLINE_ACTION_TIP } from "@/lib/workstation/offline";

type OfflineData = {
  venueId: string;
  /** Блок сообщает, на какое время его данные (для плашки «данные на HH:MM»). */
  report: (block: string, at: number) => void;
};

const OfflineDataContext = createContext<OfflineData | null>(null);

/**
 * Главная станции без связи: блоки держат снимки своих данных в браузере
 * (`useBlockData`), а здесь — плашка «Нет интернета — данные на HH:MM» по
 * самому старому из показанных блоков.
 */
export function StationOfflineProvider({
  venueId,
  timeZone,
  children,
}: {
  venueId: string;
  /** Пояс заведения: время в плашке — по его часам (неизвестен — по часам браузера). */
  timeZone?: string;
  children: ReactNode;
}) {
  const offline = useStationNetworkOffline();
  // Время блоков — в ref: блоки обновляются раз в минуту, а нужно оно только в плашке.
  const times = useRef(new Map<string, number>());
  const [, bump] = useState(0);
  const offlineRef = useRef(offline);
  offlineRef.current = offline;
  const report = useCallback((block: string, at: number) => {
    if (times.current.get(block) === at) return;
    times.current.set(block, at);
    if (offlineRef.current) bump((n) => n + 1);
  }, []);
  const value = useMemo(() => ({ venueId, report }), [venueId, report]);
  const oldest = times.current.size ? Math.min(...times.current.values()) : null;
  return (
    <OfflineDataContext.Provider value={value}>
      {offline ? <OfflineBanner at={oldest} timeZone={timeZone} /> : null}
      {children}
    </OfflineDataContext.Provider>
  );
}

/** null — вне главной станции: снимков нет. */
export function useStationOfflineData(): OfflineData | null {
  return useContext(OfflineDataContext);
}

/** «Новый резерв» в шапке главной станции: без связи — неактивна, с подсказкой. */
export function StationNewReservation() {
  const offline = useStationNetworkOffline();
  if (offline) {
    return (
      <span data-tip={OFFLINE_ACTION_TIP} className="inline-flex shrink-0 self-start md:self-auto">
        <Button disabled>
          <Plus />
          Новый резерв
        </Button>
      </span>
    );
  }
  return (
    <Button asChild className="shrink-0 self-start md:self-auto">
      <Link href="/crm/hall?create=reservation">
        <Plus />
        Новый резерв
      </Link>
    </Button>
  );
}
