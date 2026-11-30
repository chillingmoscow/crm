"use client";

import { createContext, useContext, type ReactNode } from "react";

const WorkstationModeContext = createContext(false);

/**
 * Сессия рабочей станции для глубоких частей оболочки (колокольчик,
 * верхняя панель), до которых проп из dashboard-layout не дотянуть.
 */
export function WorkstationModeProvider({ value, children }: { value: boolean; children: ReactNode }) {
  return <WorkstationModeContext.Provider value={value}>{children}</WorkstationModeContext.Provider>;
}

/** `true` — открыт вход рабочей станции: только её разделы. */
export function useWorkstationMode(): boolean {
  return useContext(WorkstationModeContext);
}
