import { formatDateCell } from "../format/date.ts";
import type { TableOrders } from "./open-orders.ts";
import { UNCLOSED_LABEL } from "./reservations.ts";
import { statusLabel, statusTone, tableState } from "./status.ts";
import { formatClock, formatDuration } from "./time.ts";
import type { DisplayStatus, HallReservation, HallTable, StatusTone } from "./types.ts";

/**
 * Что показывает карточка стола в виде «Столы» (спека, «Экран „Зал“»):
 * сидят — гость с кольцом времени и таймером; ждём/опаздывают и «скоро
 * придут» — гость ближайшей брони; свободен — «До 21:30» / «Весь вечер».
 * Нижняя строка — следующая бронь («Дальше 22:00 · Марина, 2 гостя»).
 */

/**
 * `unclosed` — прошедший день: за столом осталась бронь «сидят» или «ждём».
 * `cashier` — по резервам стол свободен, а на кассе Quick Resto открыт заказ («Занят по
 * кассе», миграция 486): сейчас не свободен, но резерв на другое время ставится, посадка —
 * с предупреждением.
 */
export type CardKind = "closed" | "seated" | "waiting" | "soon" | "free" | "unclosed" | "cashier";

/** Ждём гостей: время брони наступило (и опаздывают). */
const WAITING: ReadonlySet<DisplayStatus> = new Set(["due", "late", "late_red", "noshow_prompt"]);
/** Кольцо и «ещё» желтеют за столько минут до конца брони. */
const RING_WARN_MIN = 15;

export type SeatedTimer = {
  /** Сколько сидят: «1:23». */
  elapsed: string;
  /** «ещё 1:45» или «+0:45 сверх резерва». */
  rest: string;
  /** Конец резерва: «01:30». */
  until: string;
  /** Сверх резерва: «+0:45»; не вышло — null. */
  overBy: string | null;
  /** Минут до конца резерва (меньше нуля — засиделись). */
  remainingMin: number;
  over: boolean;
  /** До конца брони ≤ 15 мин. */
  ending: boolean;
  /** Прошедшая доля брони для кольца, 0..1. */
  progress: number;
};

export type TableCardModel<R extends HallReservation = HallReservation> = {
  kind: CardKind;
  status: DisplayStatus;
  label: string;
  tone: StatusTone;
  /** Рамка карточки: опоздание, «заканчивают», «время вышло». */
  alert: "warning" | "danger" | null;
  /** Бронь в теле: сидят — текущая, ждём / скоро — ближайшая. */
  main: R | null;
  /** Остальные компании за этим столом (499): сидят вместе с `main`. */
  others: R[];
  /** Бронь нижней строки «Дальше …». */
  following: R | null;
  timer: SeatedTimer | null;
  /**
   * Когда стол освободится: по той из сидящих компаний, чей резерв кончается позже всех
   * (499). null — не сидят или кто-то уже сидит сверх резерва.
   */
  freesAt: SeatedTimer | null;
  /** Ждём — «резерв на 20:05», скоро — «через 12 мин», не закрыт — «с 21:05, резерв до 23:00». */
  waitText: string | null;
  /** Свободен: крупная строка и подпись (у другого дня подписи нет — `dayCount`). */
  free: { title: string; sub: string | null; dayCount: number } | null;
  /**
   * Минут от «сейчас» до следующей брони стола — для посадки без брони;
   * null — броней дальше нет (или на экране не сегодня).
   */
  gapMin: number | null;
  /** Открытый заказ Quick Resto на столе (сегодня); у сидящих и ждущих — только подпись. */
  cashier: TableOrders | null;
};

/** Статус стола с открытым заказом на кассе и без гостей резерва. */
export const CASHIER_LABEL = "Занят по кассе";

/** «Скоро освободится»: до конца резерва сидящих гостей столько минут или меньше. */
export const SOON_FREE_MIN = 30;

/** Стол освободится в ближайшие `SOON_FREE_MIN` минут (сидят, время ещё не вышло). */
export function soonFree(model: Pick<TableCardModel, "kind" | "freesAt">): boolean {
  return model.kind === "seated" && model.freesAt !== null && model.freesAt.remainingMin > 0 && model.freesAt.remainingMin <= SOON_FREE_MIN;
}

/** Длительность таймером: 105 → «1:45». */
export function formatTimer(min: number): string {
  const m = Math.max(0, Math.round(min));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

/** День забытых гостей: «28 ноя». Год не пишем — это всегда один из последних вечеров. */
export function carriedDay(date: string): string {
  return formatDateCell(date, undefined, { now: new Date(`${date}T12:00:00`) }) ?? date;
}

function isActive(r: HallReservation): boolean {
  return r.state === "booked" || r.state === "seated";
}

export function seatedTimer(r: HallReservation, nowMin: number): SeatedTimer {
  const end = r.startMin + r.durationMin;
  const remaining = end - nowMin;
  const over = remaining <= 0;
  const since = r.arrivedMin ?? r.startMin;
  const progress = r.durationMin > 0 ? (nowMin - r.startMin) / r.durationMin : 1;
  return {
    elapsed: formatTimer(nowMin - since),
    rest: over ? `+${formatTimer(-remaining)} сверх резерва` : `ещё ${formatTimer(remaining)}`,
    until: formatClock(end),
    overBy: over ? `+${formatTimer(-remaining)}` : null,
    remainingMin: remaining,
    over,
    ending: !over && remaining <= RING_WARN_MIN,
    progress: over ? 1 : Math.min(1, Math.max(0, progress)),
  };
}

/**
 * Карточка стола. `isToday` — на экране сегодняшний рабочий день: только у
 * него есть «сейчас»; у другого дня карточка показывает план (сидящих — как
 * есть, остальное — «До 21:30» / «Весь вечер» и число броней). В прошедшем
 * дне (`isPast`) стол, где осталась бронь «сидят» или «ждём», — незакрытый
 * (`unclosed`): гость брони и её статус, без таймера. Так же и сегодня стол, за
 * которым по базе ещё сидят гости прошлого дня (`carriedFrom`, `carryOver`):
 * «Сидят — стол не закрыт · с 28 ноя, 22:05»; закрывают его в том дне.
 * `cashier` — открытый заказ Quick Resto на столе (`tableOrders`): только у сегодняшнего
 * дня; свободный по резервам стол с заказом — «Занят по кассе» (`kind: "cashier"`).
 */
export function tableCard<R extends HallReservation>(
  t: HallTable, rs: R[], nowMin: number, isToday: boolean, isPast = false, cashier: TableOrders | null = null,
): TableCardModel<R> {
  const state = tableState(t, rs, nowMin);
  const mine = rs
    .filter((r) => isActive(r) && r.tableIds.includes(t.id))
    .sort((a, b) => a.startMin - b.startMin);
  const booked = mine.filter((r) => r.state === "booked");
  const current = (state.current as R | null) ?? null;
  const next = (state.next as R | null) ?? null;

  const base = {
    status: state.status,
    label: "",
    tone: statusTone(state.status),
    alert: null,
    main: null,
    others: [],
    following: null,
    timer: null,
    freesAt: null,
    waitText: null,
    free: null,
    gapMin: null,
    cashier: isToday && !isPast ? cashier : null,
  } satisfies Omit<TableCardModel<R>, "kind">;

  if (state.status === "closed") {
    return { ...base, kind: "closed", label: statusLabel("closed", 0), cashier: null };
  }

  const others = (main: R) => (state.seated as R[]).filter((r) => r.id !== main.id);
  const alertOf = (tone: StatusTone) => (tone === "warning" || tone === "danger" ? tone : null);

  if (current?.carriedFrom) {
    return {
      ...base,
      kind: "unclosed",
      label: UNCLOSED_LABEL.seated,
      tone: "warning",
      alert: "warning",
      main: current,
      others: others(current),
      following: next,
      waitText: `с ${carriedDay(current.carriedFrom)}, ${formatClock(current.arrivedMin ?? current.startMin)}`,
    };
  }

  if (isPast && (current || next)) {
    const main = (current ?? next) as R;
    const end = formatClock(main.startMin + main.durationMin);
    return {
      ...base,
      kind: "unclosed",
      label: UNCLOSED_LABEL[main.state === "seated" ? "seated" : "booked"],
      tone: "warning",
      alert: "warning",
      main,
      others: main.state === "seated" ? others(main) : [],
      following: booked.find((r) => r !== main) ?? null,
      waitText: main.state === "seated"
        ? `с ${formatClock(main.arrivedMin ?? main.startMin)}, резерв до ${end}`
        : `резерв на ${formatClock(main.startMin)}`,
    };
  }

  if (current) {
    const minutes = current.startMin + current.durationMin - nowMin;
    const label = statusLabel(state.status, Math.abs(minutes));
    const tone = statusTone(state.status, { nextStartMin: next?.startMin ?? null, nowMin });
    const timers = (state.seated as R[]).map((r) => seatedTimer(r, nowMin));
    // Рамка — по самой срочной компании за столом: первая может сидеть спокойно, а вторая задерживает следующих.
    const urgent = timers.some((t) => t.over) && statusTone("over", { nextStartMin: next?.startMin ?? null, nowMin }) === "danger";
    const freesAt = timers.some((t) => t.over) ? null : timers.reduce((a, b) => (b.remainingMin > a.remainingMin ? b : a));
    return {
      ...base, kind: "seated", label, tone, alert: urgent ? "danger" : alertOf(tone),
      main: current, others: others(current), following: next, timer: seatedTimer(current, nowMin), freesAt,
    };
  }

  if (next && isToday && (WAITING.has(state.status) || state.status === "soon")) {
    const late = nowMin - next.startMin;
    const waiting = WAITING.has(state.status);
    return {
      ...base,
      kind: waiting ? "waiting" : "soon",
      label: statusLabel(state.status, Math.max(0, late)),
      alert: alertOf(base.tone),
      main: next,
      following: booked.find((r) => r !== next) ?? null,
      waitText: waiting ? `резерв на ${formatClock(next.startMin)}` : `через ${Math.max(1, -late)} мин`,
    };
  }

  // Свободен (или другой день: план без «сейчас»).
  const first = isToday ? next : booked[0] ?? null;
  const dayCount = rs.filter(
    (r) => r.tableIds.includes(t.id) && r.state !== "cancelled" && r.state !== "no_show",
  ).length;
  return {
    ...base,
    // Занят по кассе: по резервам свободен (посадка и резерв возможны), но сейчас не свободен.
    kind: base.cashier ? "cashier" : "free",
    status: "free",
    tone: base.cashier ? "neutral" : statusTone("free"),
    label: base.cashier ? CASHIER_LABEL : statusLabel("free", 0),
    following: first,
    free: {
      title: first ? `До ${formatClock(first.startMin)}` : "Весь вечер",
      sub: !isToday ? null : first ? `свободен ${formatDuration(first.startMin - nowMin)}` : "резервов больше нет",
      dayCount,
    },
    gapMin: isToday && first ? first.startMin - nowMin : null,
  };
}

/** Без брони: на сколько разместим (как в базе — до следующей брони, от 30 мин до 3 ч). */
export function walkInMinutes(gapMin: number | null): number {
  return Math.max(30, Math.min(180, gapMin ?? 180));
}
