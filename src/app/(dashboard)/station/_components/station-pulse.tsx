"use client";

import { createContext, useContext, type ReactNode } from "react";

import { useStationVenuePulse } from "@/components/shared/workstation/workstation-mode";
import { useVenuePulse, type VenuePulse } from "@/lib/workstation/use-venue-pulse";

const PulseContext = createContext<VenuePulse | null>(null);

/**
 * Пульс заведения станции для блоков главной: одна подписка на страницу, блоки
 * берут из неё версии своих разделов (`useBlockData`). Только на главной станции.
 * Подписка — общая на станцию (`useStationVenuePulse`, она же у напоминаний); своя —
 * только если общей нет: вторая подписка на ту же тему делила бы с ней канал.
 */
export function StationPulseProvider({ venueId, children }: { venueId: string; children: ReactNode }) {
  const shared = useStationVenuePulse();
  const own = useVenuePulse(shared ? null : venueId);
  return <PulseContext.Provider value={shared ?? own}>{children}</PulseContext.Provider>;
}

/** null — вне главной станции: блок живёт на минутном опросе. */
export function useStationPulse(): VenuePulse | null {
  return useContext(PulseContext);
}
