import { statusLabel, statusTone, reservationStatus } from "./status.ts";
import type { HallReservation, StatusTone } from "./types.ts";

/**
 * Вид «Резервы» экрана «Зал»: брони дня группами «Сейчас в зале» /
 * «Ожидаем» / «Завершены и отмены», внутри группы — по времени начала.
 */

export type ListGroup = "now" | "waiting" | "closed";

export const LIST_GROUPS: readonly ListGroup[] = ["now", "waiting", "closed"];

export const LIST_GROUP_TITLE: Record<ListGroup, string> = {
  now: "Сейчас в зале",
  waiting: "Ожидаем",
  closed: "Завершены и отмены",
};

/** Статус незакрытой брони прошедшего дня — на карточке стола, в «Резервах», таймлайне и мини-карточке. */
export const UNCLOSED_LABEL = {
  booked: "Ждём — не закрыто",
  seated: "Сидят — стол не закрыт",
} as const;

/**
 * Прошедший день: «сидят» и «ждём» там — не «сейчас в зале» и не «ожидаем», а
 * незакрытое (стол забыли закрыть, неявку или отмену — отметить).
 */
export const PAST_LIST_GROUP_TITLE: Record<ListGroup, string> = {
  now: UNCLOSED_LABEL.seated,
  waiting: UNCLOSED_LABEL.booked,
  closed: LIST_GROUP_TITLE.closed,
};

export function listGroup(r: HallReservation): ListGroup {
  if (r.state === "seated") return "now";
  if (r.state === "booked") return "waiting";
  return "closed";
}

/**
 * Резерв «закончился»: завершён, отменён или гости не пришли (в том числе посадка без
 * резерва, гости которой ушли). «Список» по умолчанию их скрывает (`showDone`).
 */
export function isDoneReservation(r: Pick<HallReservation, "state">): boolean {
  return r.state === "finished" || r.state === "cancelled" || r.state === "no_show";
}

/** Что показать в «Списке»: с `showDone` — всё, без него — только ждущие и сидящие. */
export function listVisible<R extends Pick<HallReservation, "state">>(rs: R[], showDone: boolean): R[] {
  return showDone ? rs : rs.filter((r) => !isDoneReservation(r));
}

/** Сколько резервов прячет «Список», пока завершённые и отмены выключены. */
export function doneCount(rs: Pick<HallReservation, "state">[]): number {
  return rs.filter(isDoneReservation).length;
}

/** Подпись переключателя в строке вкладок; при нуле — без скобок. */
export function doneToggleLabel(n: number): string {
  return n > 0 ? `Завершены и отмены (${n})` : "Завершены и отмены";
}

/** Строки таблицы по порядку групп и времени: подряд идущие строки одной группы — одна группа. */
export function reservationRows<R extends HallReservation>(rs: R[]): R[] {
  const order = (r: R) => LIST_GROUPS.indexOf(listGroup(r));
  return [...rs].sort((a, b) => order(a) - order(b) || a.startMin - b.startMin || a.id.localeCompare(b.id));
}

/** Ближайшая бронь на столах этой брони после её начала — «дальше бронь в 22:00». */
export function nextOnTables<R extends HallReservation>(r: HallReservation, rs: R[]): R | null {
  return rs
    .filter((o) => o.id !== r.id && o.state === "booked" && o.startMin >= r.startMin && o.tableIds.some((id) => r.tableIds.includes(id)))
    .sort((a, b) => a.startMin - b.startMin)[0] ?? null;
}

/**
 * Статус брони в списке. Сегодня — как на карточке стола (ждём, опаздывают,
 * сидят, заканчивают, время вышло); бронь впереди и другой день —
 * «Подтверждена» / «Ждёт подтверждения». В прошедшем дне (`isPast`) «ждём»
 * и «сидят» — незакрытое (`UNCLOSED_LABEL`), а не история; так же — гости
 * прошлого дня на сегодняшнем экране (`carriedFrom`).
 */
export function reservationBadge(
  r: HallReservation, rs: HallReservation[], nowMin: number, isToday: boolean, isPast = false,
): { label: string; tone: StatusTone } {
  // Прошедший день — незакрытое; сегодня — гости прошлого дня, чей стол не закрыли (`carriedFrom`).
  if ((isPast || r.carriedFrom) && (r.state === "booked" || r.state === "seated")) return { label: UNCLOSED_LABEL[r.state], tone: "warning" };
  switch (r.state) {
    case "finished": return { label: "Завершена", tone: "neutral" };
    case "cancelled": return { label: "Отменена", tone: "neutral" };
    case "no_show": return { label: r.cashResolved ? "Не пришли (автоматически)" : "Не пришли", tone: "neutral" };
    case "seated": {
      if (!isToday) return { label: statusLabel("seated", 0), tone: statusTone("seated") };
      // «Заканчивают» и красное «Время вышло» — только если за этими столами дальше есть бронь.
      const nextStartMin = nextOnTables(r, rs)?.startMin ?? null;
      const st = reservationStatus(r, nowMin, nextStartMin !== null);
      return { label: statusLabel(st.status, st.minutes), tone: statusTone(st.status, { nextStartMin, nowMin }) };
    }
    case "booked": {
      if (isToday) {
        const st = reservationStatus(r, nowMin, false);
        if (st.status !== "free") return { label: statusLabel(st.status, st.minutes), tone: statusTone(st.status) };
      }
      return r.confirmed
        ? { label: "Подтверждена", tone: "info" }
        : { label: "Ждёт подтверждения", tone: "neutral" };
    }
  }
}
