"use client";

import { createContext, useContext, type ReactNode } from "react";

import { useVenuePulse, type VenuePulse } from "@/lib/workstation/use-venue-pulse";

const PulseContext = createContext<VenuePulse | null>(null);

/**
 * Пульс заведения станции для блоков главной: одна подписка на страницу, блоки
 * берут из неё версии своих разделов (`useBlockData`). Только на главной станции.
 */
export function StationPulseProvider({ venueId, children }: { venueId: string; children: ReactNode }) {
  const pulse = useVenuePulse(venueId);
  return <PulseContext.Provider value={pulse}>{children}</PulseContext.Provider>;
}

/** null — вне главной станции: блок живёт на минутном опросе. */
export function useStationPulse(): VenuePulse | null {
  return useContext(PulseContext);
}
