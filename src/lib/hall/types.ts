// Минуты считаются от полуночи начала рабочего дня; «ночь» после полуночи > 1440 (01:30 → 1530).
export type ReservationState = "booked" | "seated" | "finished" | "cancelled" | "no_show";
export type Channel = "call" | "telegram" | "whatsapp" | "instagram" | "walk_in";

export type HallTable = {
  id: string;
  hallId: string;
  code: string;
  name: string;
  minGuests: number;
  maxGuests: number;
  console: "ps4" | "ps5" | null;
  isVip: boolean;
  vipHourPrice: number | null;
  sortOrder: number;
  closedToday: boolean;
  /** Стол в архиве, но на этот день на нём есть брони. */
  archived: boolean;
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
  channel: Channel;
  lateMin: number | null;
};

export type DisplayStatus =
  | "free" | "soon" | "due" | "late" | "late_red" | "noshow_prompt"
  | "seated" | "ending" | "over" | "closed";
export type StatusTone = "success" | "info" | "neutral" | "warning" | "danger";
