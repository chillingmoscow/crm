// Минуты считаются от полуночи начала рабочего дня; «ночь» после полуночи > 1440 (01:30 → 1530).
export type ReservationState = "booked" | "seated" | "finished" | "cancelled" | "no_show";
export type Channel = "call" | "telegram" | "whatsapp" | "instagram" | "walk_in";

export type HallTable = {
  id: string;
  hallId: string;
  code: string;
  name: string;
  /** Комфортная вместимость: до неё сажаем без вопросов. Не больше `maxGuests`. */
  comfortGuests: number;
  maxGuests: number;
  /** Подсказка при рассадке сверх комфортной: «подставить стул». */
  seatingNote: string | null;
  /** Описание зоны для хостес. */
  description: string | null;
  console: "ps4" | "ps5" | null;
  isVip: boolean;
  vipHourPrice: number | null;
  sortOrder: number;
  closedToday: boolean;
  /** Почему стол сегодня не используется («протечка») — только у закрытого сегодня. */
  closedReason?: string | null;
  /** Стол в архиве, но на этот день на нём есть брони. */
  archived: boolean;
};

/**
 * Занятость одного стола бронью, как её держит база (`reservation_tables`):
 * сидят — с прихода, ушли — до ухода, прежний стол после пересадки — до
 * пересадки (`current: false`). Минуты рабочего дня.
 */
export type TableStint = {
  tableId: string;
  fromMin: number;
  toMin: number;
  current: boolean;
  /**
   * Засиделись: текущий стол сидящих после конца брони, `toMin` — «сейчас»
   * сервера. Признак из базы, а не сравнение с часами устройства: отстающие
   * часы не превращают его в «занят до HH:MM».
   */
  overstay?: boolean;
};

export type HallReservation = {
  id: string;
  revision: number;
  tableIds: string[];
  guestId: string | null;
  startMin: number;
  durationMin: number;
  partySize: number;
  state: ReservationState;
  confirmed: boolean;
  arrivedMin: number | null;
  finishedMin: number | null;
  /** Стол закрыт автоматически в конце рабочего дня (миграция 453): время ухода — закрытие заведения. */
  autoFinished?: boolean;
  /** Исход забытого резерва заполнен по чекам кассы (миграция 504). */
  cashResolved?: boolean;
  /**
   * Сделала касса (миграция 512): посадку без резерва или приход по резерву. `untouched` —
   * человек не трогал; `guestsUnknown` — на кассе не указали число гостей.
   */
  cash?: { kind: "walk_in" | "arrival"; untouched: boolean; guestsUnknown: boolean };
  channel: Channel;
  /** Занятость столов из базы (`crm_hall_day`); нет — считается по времени брони (`busySpans`). */
  stints?: TableStint[];
  /**
   * С какого момента бронь держит каждый текущий стол (пересадка, правка; null —
   * с начала брони), минуты рабочего дня — и для стола с пустым периодом.
   */
  tableSinceMin?: Record<string, number | null>;
  /**
   * Гости прошлого рабочего дня, которые по базе ещё сидят (стол не закрыли):
   * рабочая дата той брони. Только у `carryOver` сегодняшнего экрана — стол
   * занят и сегодня (`stints` до «сейчас»), закрывают его в том дне.
   */
  carriedFrom?: string;
};

export type DisplayStatus =
  | "free" | "soon" | "due" | "late" | "late_red" | "noshow_prompt"
  | "seated" | "ending" | "over" | "closed";
export type StatusTone = "success" | "info" | "neutral" | "warning" | "danger";
