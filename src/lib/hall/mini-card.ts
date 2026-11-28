import { rankTables, type TableRanking } from "./booking.ts";
import { formatTimer, seatedTimer } from "./card.ts";
import type { GuestPrefKind } from "./map.ts";
import { dayMinutesToIso, formatClock } from "./time.ts";
import type { HallReservation, HallTable } from "./types.ts";

/**
 * Мини-карточка брони в «Зале» (прототип `hostess-floor.html`): сводка
 * «сидят», варианты продления, подбор стола для пересадки и правка брони
 * командой `update`. Минуты — рабочего дня (01:30 → 1530).
 */

/** Подпись группы анкеты в «Что важно знать». */
export const PREF_LABEL: Record<GuestPrefKind, string> = {
  personality: "Характер",
  hobbies: "Увлечения",
  alcohol: "Бар",
  mobility: "Перемещения",
};

/** Больше база не примет (`crm_hall_int`, durationMin до 900). */
export const MAX_DURATION_MIN = 900;

export type SeatedSummary = {
  /** Сколько сидят: «1:23». */
  elapsed: string;
  /** «из 2:30 · пришли в 19:34» или «+0:20 сверх брони». */
  line: string;
  over: boolean;
  /** Прошедшая доля брони для полоски, 0..1. */
  progress: number;
  /** Полоска: обычная, жёлтая за 15 минут до конца, красная после. */
  tone: "normal" | "warning" | "danger";
};

/** «Сидят» в сводке: таймер от прихода, срок брони и время прихода, полоска срока. */
export function seatedSummary(r: HallReservation, nowMin: number): SeatedSummary {
  const t = seatedTimer(r, nowMin);
  const arrived = r.arrivedMin ?? r.startMin;
  return {
    elapsed: t.elapsed,
    line: t.over ? t.rest : `из ${formatTimer(r.durationMin)} · пришли в ${formatClock(arrived)}`,
    over: t.over,
    progress: t.progress,
    tone: t.over ? "danger" : t.ending ? "warning" : "normal",
  };
}

/** Ближайшая бронь на столах этой брони после её начала — «дальше бронь в 22:00». */
export function nextOnTables<R extends HallReservation>(r: HallReservation, rs: R[]): R | null {
  return rs
    .filter((o) => o.id !== r.id && o.state === "booked" && o.startMin >= r.startMin && o.tableIds.some((id) => r.tableIds.includes(id)))
    .sort((a, b) => a.startMin - b.startMin)[0] ?? null;
}

export type ExtendOption = { label: string; durationMin: number };

/** «+30 мин» и «+1 ч» от текущего срока; то, что база не примет, не предлагаем. */
export function extendOptions(r: HallReservation): ExtendOption[] {
  return [
    { label: "+30 мин", durationMin: r.durationMin + 30 },
    { label: "+1 ч", durationMin: r.durationMin + 60 },
  ].filter((o) => o.durationMin <= MAX_DURATION_MIN);
}

/**
 * Занятость столов так, как её видит база (`crm_reservation_period`): у
 * сидящих и ушедших — от прихода; ушедшие держат стол до ухода. Для подбора
 * стола при пересадке: иначе список предложит стол, от которого база откажет.
 */
export function periodsAsBusy<R extends HallReservation>(rs: R[]): R[] {
  return rs.map((o) => {
    if (o.arrivedMin === null || (o.state !== "seated" && o.state !== "finished")) return o;
    const end = o.startMin + o.durationMin;
    if (o.state === "seated") return { ...o, startMin: o.arrivedMin, durationMin: Math.max(0, end - o.arrivedMin) };
    const until = Math.max(o.arrivedMin, Math.min(end, o.finishedMin ?? end));
    return { ...o, state: "booked", startMin: o.arrivedMin, durationMin: until - o.arrivedMin };
  });
}

/**
 * Столы для «Пересадить»: свободные на весь промежуток брони (у сидящих — от
 * прихода до конца срока или «сейчас», если засиделись), как на шаге «Стол»
 * новой брони. Столы самой брони не предлагаются: пересаживают за другой.
 */
export function moveRanking(
  tables: HallTable[], rs: HallReservation[], r: HallReservation, nowMin: number, favTableIds: readonly string[] = [],
): TableRanking {
  const seated = r.state === "seated";
  const from = seated ? r.arrivedMin ?? r.startMin : r.startMin;
  const end = r.startMin + r.durationMin;
  const to = seated ? Math.max(end, nowMin) : end;
  const others = periodsAsBusy(rs.filter((o) => o.id !== r.id));
  const ranking = rankTables(tables.filter((t) => !r.tableIds.includes(t.id)), others, {
    startMin: from, durationMin: Math.max(1, to - from), partySize: r.partySize, console: false, vip: false, nowMin,
  }, favTableIds);
  return ranking;
}

/** Что правится в «Изменить»: шаги «Когда» и «Стол» новой брони. */
export type EditValue = {
  date: string;
  startMin: number;
  durationMin: number;
  partySize: number;
  tableIds: string[];
  console: boolean;
  vip: boolean;
};

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * Вход команды `update`: только изменённое. Время уходит вместе с рабочей
 * датой (база сверит, что оно в неё попадает). `consoleCode` — приставка
 * выбранного стола для пожелания «PlayStation».
 */
export function updateInput(
  before: EditValue, after: EditValue, timezone: string, consoleCode: "ps4" | "ps5" | null = null,
): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  if (after.date !== before.date || after.startMin !== before.startMin) {
    input.startsAt = dayMinutesToIso(after.date, after.startMin, timezone);
    input.businessDate = after.date;
  }
  if (after.durationMin !== before.durationMin) input.durationMin = after.durationMin;
  if (after.partySize !== before.partySize) input.partySize = after.partySize;
  if (!sameSet(after.tableIds, before.tableIds)) input.tableIds = [...after.tableIds].sort();
  if (after.console !== before.console || after.vip !== before.vip) {
    input.wants = after.console || after.vip
      ? { ...(after.console ? { console: consoleCode ?? "ps5" } : {}), ...(after.vip ? { vip: true } : {}) }
      : null;
  }
  return input;
}
