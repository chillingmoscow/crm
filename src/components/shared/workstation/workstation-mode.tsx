"use client";

import { createContext, useContext, type ReactNode } from "react";

/** Открытый вход рабочей станции: где мы и кто вошёл. */
export type WorkstationInfo = {
  stationName: string;
  venueName: string;
  /** Полное имя вошедшего. */
  userName: string;
  /** `profiles.avatar_url` вошедшего; `null` — инициалы. */
  avatarUrl: string | null;
};

const WorkstationModeContext = createContext<WorkstationInfo | null>(null);

/**
 * Сессия рабочей станции для глубоких частей оболочки (меню, колокольчик,
 * верхняя панель), до которых проп из dashboard-layout не дотянуть.
 */
export function WorkstationModeProvider({
  value,
  children,
}: {
  value: WorkstationInfo | null;
  children: ReactNode;
}) {
  return <WorkstationModeContext.Provider value={value}>{children}</WorkstationModeContext.Provider>;
}

/** `true` — открыт вход рабочей станции: только её разделы. */
export function useWorkstationMode(): boolean {
  return useContext(WorkstationModeContext) !== null;
}

/** Станция и вошедший; `null` — обычный вход. */
export function useWorkstationInfo(): WorkstationInfo | null {
  return useContext(WorkstationModeContext);
}
