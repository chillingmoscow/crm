"use client";

import { createContext, useContext } from "react";
import type { GuestHit, HallDay, HallDayReservation } from "@/lib/hall/map";
import type { HallOpenOrder } from "@/lib/hall/open-orders";
import type { fitsTable } from "@/lib/hall/status";
import type { HallTable } from "@/lib/hall/types";
import type { HallDayState } from "@/lib/hall/use-hall-day";
import type { HallCalendarMode, HallCardVariant, HallColumns } from "@/lib/hall/view-prefs";

/** Вид экрана «Зал» — `?view=` в адресе; без параметра — «Столы». `calendar` — «Неделя / Месяц». */
export type HallView = "cards" | "list" | "timeline" | "calendar";
export const HALL_VIEWS: readonly HallView[] = ["cards", "list", "timeline", "calendar"];

/** Условия «Подобрать стол» (панель `TableFinder`): подходящие столы подсвечиваются во всех видах. */
export type FinderQuery = {
  startMin: number;
  durationMin: number;
  partySize: number;
  console: boolean;
  vip: boolean;
  /** «Скоро освободятся»: подсветить столы, где гости заканчивают в ближайшие 30 минут. */
  soonFree: boolean;
};

/** С чем открыть «Новую бронь» (`BookingDrawer`): стол и время (минуты дня на экране) с карточки или таймлайна, гость — с карточки гостя. */
export type BookingPrefill = {
  tableIds?: string[];
  startMin?: number;
  /** Условия «Подобрать стол» (бронь из подбора): гостей, продолжительность, PlayStation, VIP. */
  partySize?: number;
  durationMin?: number;
  console?: boolean;
  vip?: boolean;
  /** Гость, уже найденный вызывающим (карточка гостя): шаг «Гость» пропускается. */
  guest?: GuestHit;
  /** По ссылке `?create=reservation&guest=<id>` гостя не нашли — сказать об этом на шаге «Гость». */
  guestNotFound?: boolean;
  /** Черновик формы, сохранённый перед обновлением приложения (`BookingDraft`): открыть с ним и плашкой. */
  draft?: unknown;
};

/** С каким шагом открыть мини-карточку резерва (меню действий): правка, пересадка, продление, подтверждение. */
/** `guest` — сразу полная карточка гостя (клик по имени гостя на карточке стола и в «Списке»). */
export type ReservationIntent = "edit" | "move" | "extend" | "cancel" | "no_show" | "guest";

/** Подходит ли стол под условия подбора (`fitsTable`). */
export type TableFit = ReturnType<typeof fitsTable>;

export type HallContextValue = HallDayState & {
  venueId: string;
  /** Право править справочник столов (пустой зал ведёт в карточку заведения). */
  canEditTables: boolean;
  /** Право открыть базу гостей: кнопка «Карточка гостя» в мини-карточке резерва. */
  canViewGuests: boolean;
  /** Право удалять резервы совсем (по умолчанию — только владелец): пункт «Удалить резерв» в «⋯». */
  canDelete: boolean;
  /** «Удалить резерв» (с `canDelete`): подтверждение, удаление и уведомление. */
  removeReservation: (r: HallDayReservation, tables: HallTable[]) => void;
  /** Станция без связи, а резервы этому человеку менять можно: кнопки видны неактивными с подсказкой. */
  manageBlockedOffline: boolean;
  /** Дата из адреса; null — «сегодня». */
  date: string | null;
  /** Выбрать день; `null` или сегодняшняя дата — вернуться к «сегодня». */
  setDate: (date: string | null) => void;
  /** На экране сегодняшний рабочий день: показатели «сейчас» имеют смысл. */
  isToday: boolean;
  /** На экране прошедший рабочий день: только просмотр — ни посадки, ни новых броней. */
  isPast: boolean;
  view: HallView;
  setView: (view: HallView) => void;
  /** Выбранные залы (`?hall=id,id`, запоминаются в браузере); null — все залы. */
  hallIds: string[] | null;
  /** Выбрать залы: все выбранные или пусто — «Все залы» (null). */
  setHallIds: (hallIds: string[] | null) => void;
  /** Столов в ряд в «Столах» (запоминается в браузере); null — по ширине экрана. */
  columns: HallColumns;
  setColumns: (columns: HallColumns) => void;
  /** Сколько карточек не уже `HALL_CARD_MIN_PX` помещается в ряд сейчас (меряет «Столы»); null — не мерили. */
  fitColumns: number | null;
  setFitColumns: (n: number | null) => void;
  /** Вид карточки стола: «Классика» или «Акцент», выбор в этом браузере (`HALL_CARD_VARIANTS`). */
  cardVariant: HallCardVariant;
  setCardVariant: (variant: HallCardVariant) => void;
  /** «Неделя / Месяц»: какой период показывать (выбор в этом браузере); стрелки шапки двигают на него. */
  calendarMode: HallCalendarMode;
  setCalendarMode: (mode: HallCalendarMode) => void;
  /**
   * Столы и брони выбранного зала (многостольная бронь — если хоть один стол в нём);
   * `carryOver` — гости прошлых дней этого зала, чей стол не закрыли (только сегодня).
   */
  scope: { tables: HallTable[]; reservations: HallDayReservation[]; carryOver: HallDayReservation[] };
  /**
   * Занятость столов: брони дня и, сегодня, гости прошлых дней, которые по базе ещё
   * сидят (`day.carryOver`). Всё, что решает «свободен ли стол» (карточка, подбор,
   * «Разместить», таймлайн, пересадка), берёт брони отсюда, а не из `day.reservations`.
   */
  occupancy: HallDayReservation[];
  /**
   * Открытые заказы Quick Resto по столам (`tableOrders`, только сегодня): «Занят по кассе».
   * Только сведения: стол не свободен сейчас, резерв на другое время ставится, посадка —
   * с предупреждением.
   */
  cashier: ReadonlyMap<string, HallOpenOrder>;
  finderOpen: boolean;
  setFinderOpen: (open: boolean) => void;
  finder: FinderQuery;
  setFinder: (patch: Partial<FinderQuery>) => void;
  /**
   * Итог подбора по столам выбранного зала (id стола → `fitsTable`); null —
   * панель подбора закрыта. Виды подсвечивают `ok` и гасят остальные.
   */
  fits: ReadonlyMap<string, TableFit> | null;
  /** Открытая «Новая бронь» и её заготовка; null — закрыта. */
  booking: BookingPrefill | null;
  openBooking: (prefill?: BookingPrefill) => void;
  closeBooking: () => void;
  /**
   * Выбранная бронь (id) — карточка стола, строка «Резервов» или плашка
   * «Таймлайна»; по ней открыта мини-карточка брони (`ReservationDrawer`).
   * null — ничего не выбрано. Гость прошлого дня (`carryOver`) открывается в
   * своём дне: экран переходит туда и открывает бронь, когда день загрузится.
   */
  selectedReservationId: string | null;
  /** `intent` — сразу открыть шаг мини-карточки (меню действий «⋯» и правой кнопки). */
  selectReservation: (id: string | null, intent?: ReservationIntent) => void;
  /**
   * Стол, подсвеченный после действия (на ~1,4 с): синим — посадка и возврат,
   * зелёным — «Закрыть стол» (стол освободился). Ставят действия откуда угодно:
   * карточка, меню правой кнопки, мини-карточка.
   */
  flash: { tableId: string; tone: "brand" | "success" } | null;
  flashTable: (tableId: string, tone?: "brand" | "success") => void;
};

export const HallContext = createContext<HallContextValue | null>(null);

/** Состояние экрана «Зал» для видов, панелей и окон внутри `HallClient`. */
export function useHall(): HallContextValue {
  const value = useContext(HallContext);
  if (!value) throw new Error("useHall вызван вне HallClient");
  return value;
}

export type { HallDay, HallDayReservation };
