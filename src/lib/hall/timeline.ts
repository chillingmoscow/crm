import { chartHours } from "./overview.ts";
import { nextOnTables } from "./reservations.ts";
import { displaySpans, fitsTable, reservationStatus, statusTone } from "./status.ts";
import type { HallReservation, HallTable } from "./types.ts";

/**
 * Вид «Таймлайн» экрана «Зал»: ось часов, плашки броней по столам и
 * заготовка новой брони под указателем. Минуты — рабочего дня (01:30 → 1530).
 */

export type TimelineRange = { from: number; to: number };

/** Шаг заготовки «+ 21:30». */
export const SLOT_STEP_MIN = 30;
/** Длина заготовки на свободном отрезке (как в прототипе — 2 ч). */
export const SLOT_LENGTH_MIN = 120;

const LATE = new Set(["late", "late_red", "noshow_prompt"]);

/**
 * Часы оси: 14:00–03:00, шире — если брони или «сейчас» (только сегодня)
 * выходят за них; не дальше рабочего дня (`dayStartHour` … +24 ч).
 */
export function timelineRange(
  rs: HallReservation[], nowMin: number, dayStartHour: number, isToday: boolean,
): TimelineRange {
  // У другого дня «сейчас» нет: засидевшихся не тянем до текущего момента.
  const hours = chartHours(rs, isToday ? nowMin : -Infinity, dayStartHour);
  if (hours.length === 0) return { from: 14 * 60, to: 27 * 60 };
  return { from: hours[0], to: hours[hours.length - 1] + 60 };
}

/** Часы для подписей оси (без правой границы: подпись там не помещается). */
export function rangeHours(range: TimelineRange): number[] {
  const out: number[] = [];
  for (let h = range.from; h < range.to; h += 60) out.push(h);
  return out;
}

/** Позиция минуты на оси, % ширины дорожки (0..100). */
export function pct(min: number, range: TimelineRange): number {
  const span = range.to - range.from;
  if (span <= 0) return 0;
  return Math.min(100, Math.max(0, ((min - range.from) / span) * 100));
}

/** Сколько прошлого видно слева от «сейчас», когда таймлайн открывают. */
export const OPEN_PAST_MIN = 60;
/** Отступ перед первым резервом другого дня. */
const OPEN_LEAD_MIN = 30;

/**
 * Прокрутка вбок при открытии таймлайна (телефон, планшет): сегодня — к «сейчас» с часом
 * прошлого слева, в другой день — к первому резерву, без резервов — к началу оси. `trackWidth` —
 * ширина дорожки без колонки столов: та закреплена и прокрутке не мешает.
 */
export function openScrollLeft(
  bars: readonly { from: number }[], nowMin: number, isToday: boolean, range: TimelineRange, trackWidth: number,
): number {
  const target = isToday && nowMin >= range.from && nowMin <= range.to
    ? nowMin - OPEN_PAST_MIN
    : bars.length ? Math.min(...bars.map((b) => b.from)) - OPEN_LEAD_MIN : range.from;
  return Math.round((pct(target, range) / 100) * Math.max(0, trackWidth));
}

/** Минута под указателем: `x` — от левого края дорожки шириной `width`. */
export function minuteAtX(x: number, width: number, range: TimelineRange): number {
  if (width <= 0) return range.from;
  const share = Math.min(1, Math.max(0, x / width));
  return range.from + share * (range.to - range.from);
}

export type BarKind = "seated" | "booked" | "late" | "done";

export type TimelineBar<R extends HallReservation = HallReservation> = {
  r: R;
  /**
   * Отрезок плашки — занятость стола по строкам базы (`displaySpans`): сидят — с
   * прихода (на новом столе после пересадки — с пересадки) до конца брони или до
   * «сейчас», ушли — до ухода (засидевшиеся — со штриховкой сверх брони).
   */
  from: number;
  to: number;
  kind: BarKind;
  /** Сидят (или сидели, если ушли) сверх брони: с этой минуты плашка заштрихована; иначе null. */
  overFrom: number | null;
  /** Засиделись, а стол уже нужен следующим: хвост красный (иначе жёлтый). */
  urgent: boolean;
  /** Прежний стол брони: гостей пересадили, отрезок — до пересадки (серая плашка). */
  moved: boolean;
  /** Штриховой хвост обрезан по началу следующей брони на этом столе: рисуем метку обреза. */
  cut: boolean;
};

/**
 * Плашки стола — по одной на каждый отрезок занятости этого стола бронью
 * (`busySpans`, строки `stints` из `crm_hall_day`): многостольная бронь
 * рисуется на каждом своём столе, пересаженная — на новом столе с момента
 * пересадки и серым отрезком на прежнем. Отмены и неявки стол не занимают и
 * не рисуются.
 */
export function tableBars<R extends HallReservation>(
  t: HallTable, rs: R[], nowMin: number, isToday: boolean,
): TimelineBar<R>[] {
  // У другого дня «сейчас» нет: засидевшихся до текущего момента не тянем.
  const now = isToday ? nowMin : undefined;
  const bars: TimelineBar<R>[] = [];
  for (const r of rs) {
    const end = r.startMin + r.durationMin;
    // Показ: ушедшие засидевшиеся — до ухода (`displaySpans`), сверх брони — штриховка.
    for (const span of displaySpans(r, t.id, now)) {
      let kind: BarKind = "booked";
      if (!span.current || r.state === "finished") kind = "done";
      else if (r.state === "seated") kind = "seated";
      else if (isToday && LATE.has(reservationStatus(r, nowMin, false).status)) kind = "late";
      bars.push({
        r,
        from: span.from,
        to: Math.max(span.from, span.to),
        kind,
        overFrom: span.current && ((r.state === "seated" && isToday && span.overstay) || (r.state === "finished" && span.to > end))
          ? Math.max(span.from, end) : null,
        urgent: false,
        moved: !span.current,
        cut: false,
      });
    }
  }
  bars.sort((a, b) => a.from - b.from);
  // Хвост засидевшихся не наезжает на следующую бронь стола: обрезаем по её началу,
  // чтобы та плашка читалась и нажималась (сама бронь в хвост не входит).
  for (const bar of bars) {
    if (bar.overFrom === null) continue;
    // Соседей по столу (499) хвост не режет: они сидят вместе, у каждого своя дорожка.
    const next = bars.find((o) => o.r.id !== bar.r.id && (o.kind === "booked" || o.kind === "late") && o.from > bar.overFrom! && o.from < bar.to);
    if (next) {
      bar.to = next.from;
      bar.cut = true;
    }
    bar.urgent = bar.kind === "seated"
      && statusTone("over", { nextStartMin: nextOnTables(bar.r, rs)?.startMin ?? null, nowMin }) === "danger";
  }
  return bars;
}

/**
 * Дорожки внутри строки стола: пересекающиеся плашки (несколько компаний, 499)
 * делят её высоту. `bars` — по началу, как отдаёт `tableBars`.
 */
export function barLanes(bars: readonly Pick<TimelineBar, "from" | "to">[]): { lane: number; lanes: number }[] {
  const out: { lane: number; lanes: number }[] = bars.map(() => ({ lane: 0, lanes: 1 }));
  let cluster: number[] = [];
  let ends: number[] = [];
  const close = () => {
    for (const i of cluster) out[i].lanes = ends.length;
    cluster = [];
    ends = [];
  };
  bars.forEach((bar, i) => {
    if (cluster.length && bar.from >= Math.max(...ends)) close();
    const free = ends.findIndex((end) => end <= bar.from);
    const lane = free < 0 ? ends.length : free;
    ends[lane] = bar.to;
    out[i].lane = lane;
    cluster.push(i);
  });
  close();
  return out;
}

/** Положение плашки в % дорожки и доля штриховки (% ширины плашки). */
export function barBox(bar: TimelineBar, range: TimelineRange): { left: number; width: number; over: number } {
  const left = pct(bar.from, range);
  const right = pct(bar.to, range);
  const width = Math.max(0, right - left);
  let over = 0;
  if (bar.overFrom !== null && width > 0) {
    over = ((right - pct(bar.overFrom, range)) / width) * 100;
    over = Math.min(100, Math.max(0, over));
  }
  return { left, width, over };
}

/** Шаг, до которого округляется начало заготовки сразу после чужой брони. */
const BAR_END_STEP_MIN = 5;

/**
 * Заготовка новой брони под указателем. Начало — по 30 минут вниз (сегодня —
 * не раньше ближайшего получаса); если этот получас ещё занят бронью, которая
 * кончается до указателя, — конец той брони, округлённый вверх до 5 минут:
 * свободное время сразу за плашкой не пропадает. Заготовка не уезжает от
 * указателя дальше одного шага вправо; длина — 2 ч или до следующей брони.
 * Занято ли место, решает `fitsTable`. Прошлое и закрытый стол — null.
 */
export function slotAt(
  pointerMin: number,
  t: HallTable,
  rs: HallReservation[],
  opts: { nowMin: number; isToday: boolean; range: TimelineRange; lengthMin?: number },
): { startMin: number; endMin: number } | null {
  const { nowMin, isToday, range } = opts;
  if (t.closedToday || t.archived) return null;
  if (pointerMin < range.from || pointerMin > range.to) return null;
  if (isToday && pointerMin < nowMin) return null;
  const fitAt = (startMin: number) => fitsTable(t, rs, {
    startMin, durationMin: SLOT_STEP_MIN, partySize: 1, nowMin: isToday ? nowMin : undefined,
  });

  let start = Math.floor(pointerMin / SLOT_STEP_MIN) * SLOT_STEP_MIN;
  if (isToday) start = Math.max(start, Math.ceil(nowMin / SLOT_STEP_MIN) * SLOT_STEP_MIN);
  start = Math.max(start, range.from);
  let fit = fitAt(start);
  if (!fit.ok && fit.reason === "busy" && fit.busyUntil !== undefined) {
    // Получас занят бронью, которая кончается под указателем, — начнём сразу после неё.
    const after = Math.ceil(fit.busyUntil / BAR_END_STEP_MIN) * BAR_END_STEP_MIN;
    if (after > start && after <= pointerMin + BAR_END_STEP_MIN) {
      start = after;
      fit = fitAt(start);
    }
  }
  if (!fit.ok) return null;
  // Не уводим заготовку от указателя: больше шага вправо — не показываем.
  if (start - pointerMin > SLOT_STEP_MIN) return null;
  if (start + SLOT_STEP_MIN > range.to) return null;
  let end = Math.min(start + (opts.lengthMin ?? SLOT_LENGTH_MIN), range.to);
  if (fit.nextStartMin !== null) end = Math.min(end, fit.nextStartMin);
  return { startMin: start, endMin: end };
}
