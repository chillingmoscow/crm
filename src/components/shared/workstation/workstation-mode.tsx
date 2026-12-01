"use client";

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

import { CheckInDialog } from "./check-in-dialog";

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
const CheckInContext = createContext<(() => void) | null>(null);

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
  // Окно «Отметить приход» живёт здесь, над меню: на телефоне меню (выезжающая
  // панель) закрывается при открытии окна и не уносит его с собой.
  const [checkIn, setCheckIn] = useState({ open: false, session: 0 });
  const openCheckIn = useCallback(() => setCheckIn((c) => ({ open: true, session: c.session + 1 })), []);
  const onOpenChange = useCallback((open: boolean) => setCheckIn((c) => ({ ...c, open })), []);
  return (
    <WorkstationModeContext.Provider value={value}>
      <CheckInContext.Provider value={value ? openCheckIn : null}>
        {children}
        {value && <CheckInDialog open={checkIn.open} session={checkIn.session} onOpenChange={onOpenChange} />}
      </CheckInContext.Provider>
    </WorkstationModeContext.Provider>
  );
}

/** `true` — открыт вход рабочей станции: только её разделы. */
export function useWorkstationMode(): boolean {
  return useContext(WorkstationModeContext) !== null;
}

/** Станция и вошедший; `null` — обычный вход. */
export function useWorkstationInfo(): WorkstationInfo | null {
  return useContext(WorkstationModeContext);
}

/** Открыть «Отметить приход»; `null` — не станция. */
export function useOpenCheckIn(): (() => void) | null {
  return useContext(CheckInContext);
}
