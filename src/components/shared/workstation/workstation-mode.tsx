"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import { anyLayerOpen, isEditableTarget } from "@/lib/dom/editable-target";
import { unlockCheckInSound } from "@/lib/workstation/check-in-sound";
import type { TipNeed } from "@/lib/workstation/tips";

import { CheckInDialog } from "./check-in-dialog";
import { StationCorner } from "./station-corner";

/** Открытый вход рабочей станции: где мы и кто вошёл. */
export type WorkstationInfo = {
  stationName: string;
  venueName: string;
  /** Полное имя вошедшего. */
  userName: string;
  /** `profiles.avatar_url` вошедшего; `null` — инициалы. */
  avatarUrl: string | null;
  /** Кто вошёл: счётчик подсказок «А вы знали?» на этом компьютере — свой у каждого. */
  userId: string;
  /** Включённые блоки главной и права вошедшего — какие подсказки «А вы знали?» уместны. */
  tipFeatures: TipNeed[];
};

const WorkstationModeContext = createContext<WorkstationInfo | null>(null);
const CheckInContext = createContext<((firstDigit?: string) => void) | null>(null);

/**
 * Сессия рабочей станции для глубоких частей оболочки (меню, колокольчик,
 * верхняя панель), до которых проп из dashboard-layout не дотянуть.
 *
 * На станции здесь же:
 * - ПИН с клавиатуры: цифра, нажатая не в поле ввода и без открытого окна или
 *   меню, открывает «Отметить приход» с этой цифрой (ничего нажимать не нужно);
 * - звук отметки будится на первом нажатии (политика автозапуска браузера);
 * - угол экрана — подсказка «Наберите свой ПИН» и «А вы знали?» (`StationCorner`).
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
  const [checkIn, setCheckIn] = useState({ open: false, session: 0, firstDigit: "" });
  const openCheckIn = useCallback(
    (firstDigit?: string) =>
      setCheckIn((c) => ({ open: true, session: c.session + 1, firstDigit: typeof firstDigit === "string" ? firstDigit : "" })),
    [],
  );
  const onOpenChange = useCallback((open: boolean) => setCheckIn((c) => ({ ...c, open })), []);
  const station = value !== null;

  useEffect(() => {
    if (!station) return;
    return unlockCheckInSound();
  }, [station]);

  // ПИН с клавиатуры. На document — раньше обработчиков на window (горячие клавиши
  // «Резервов» видят defaultPrevented и цифру не берут). Окно отметки — role="dialog",
  // поэтому, пока оно открыто, цифры ловит только оно само.
  useEffect(() => {
    if (!station) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (!/^\d$/.test(e.key)) return;
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement) || anyLayerOpen()) return;
      e.preventDefault();
      openCheckIn(e.key);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [station, openCheckIn]);

  return (
    <WorkstationModeContext.Provider value={value}>
      <CheckInContext.Provider value={value ? openCheckIn : null}>
        {children}
        {value && (
          <>
            <CheckInDialog
              open={checkIn.open}
              session={checkIn.session}
              firstDigit={checkIn.firstDigit}
              onOpenChange={onOpenChange}
            />
            {/* Вошёл другой человек — его подсказки и его счётчик с чистого листа. */}
            <StationCorner key={value.userId} userId={value.userId} features={value.tipFeatures} checkInOpen={checkIn.open} />
          </>
        )}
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

/** Открыть «Отметить приход» (с первой цифрой ПИНа или пустым); `null` — не станция. */
export function useOpenCheckIn(): ((firstDigit?: string) => void) | null {
  return useContext(CheckInContext);
}
