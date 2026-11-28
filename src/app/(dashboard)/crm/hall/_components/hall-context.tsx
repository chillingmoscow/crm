"use client";

import { createContext, useContext } from "react";
import type { HallDay, HallDayReservation } from "@/lib/hall/map";
import type { HallTable } from "@/lib/hall/types";
import type { HallDayState } from "@/lib/hall/use-hall-day";

/** Вид экрана «Зал» — `?view=` в адресе; без параметра — «Столы». */
export type HallView = "cards" | "list" | "timeline";
export const HALL_VIEWS: readonly HallView[] = ["cards", "list", "timeline"];

/** Условия «Подобрать стол» (панель — Task 7): подходящие столы подсвечиваются во всех видах. */
export type FinderQuery = {
  startMin: number;
  durationMin: number;
  partySize: number;
  console: boolean;
  vip: boolean;
};

/** С чем открыть «Новую бронь» (панель — Task 9): стол и время с карточки или таймлайна, гость — с карточки гостя. */
export type BookingPrefill = {
  tableIds?: string[];
  startMin?: number;
  guestId?: string;
};

export type HallContextValue = HallDayState & {
  venueId: string;
  /** Право править справочник столов (пустой зал ведёт в карточку заведения). */
  canEditTables: boolean;
  /** Дата из адреса; null — «сегодня». */
  date: string | null;
  /** Выбрать день; `null` или сегодняшняя дата — вернуться к «сегодня». */
  setDate: (date: string | null) => void;
  /** На экране сегодняшний рабочий день: показатели «сейчас» имеют смысл. */
  isToday: boolean;
  view: HallView;
  setView: (view: HallView) => void;
  /** Выбранный зал (`?hall=`); null — все залы. */
  hallId: string | null;
  setHallId: (hallId: string | null) => void;
  /** Столы и брони выбранного зала (многостольная бронь — если хоть один стол в нём). */
  scope: { tables: HallTable[]; reservations: HallDayReservation[] };
  finderOpen: boolean;
  setFinderOpen: (open: boolean) => void;
  finder: FinderQuery;
  setFinder: (patch: Partial<FinderQuery>) => void;
  /** Открытая «Новая бронь» и её заготовка; null — закрыта. */
  booking: BookingPrefill | null;
  openBooking: (prefill?: BookingPrefill) => void;
  closeBooking: () => void;
};

export const HallContext = createContext<HallContextValue | null>(null);

/** Состояние экрана «Зал» для видов, панелей и окон внутри `HallClient`. */
export function useHall(): HallContextValue {
  const value = useContext(HallContext);
  if (!value) throw new Error("useHall вызван вне HallClient");
  return value;
}

export type { HallDay, HallDayReservation };
