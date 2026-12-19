import type { HallReservation } from "./types";

type SwapRow = Pick<HallReservation, "id" | "state" | "tableIds" | "startMin" | "carriedFrom" | "channel">;

/**
 * С кем резерв может поменяться столами (`crm_reservation_swap`, миграция 524): другие
 * резервы того же дня, которые ждут гостей или уже сидят, со своими столами и без общих
 * столов с этим. Гости прошлого дня (`carriedFrom`) не меняются — их стол закрывают в том дне.
 * По времени начала.
 */
export function swapCandidates<R extends SwapRow>(r: SwapRow, reservations: readonly R[]): R[] {
  const own = new Set(r.tableIds);
  return reservations
    .filter((x) => x.id !== r.id && (x.state === "booked" || x.state === "seated") && !x.carriedFrom
      && x.tableIds.length > 0 && !x.tableIds.some((id) => own.has(id)))
    .sort((a, b) => a.startMin - b.startMin || a.id.localeCompare(b.id));
}

/** Можно ли менять столами этот резерв: ждёт гостей или сидит, со столом, не гости прошлого дня. */
export function canSwap(r: SwapRow): boolean {
  return (r.state === "booked" || r.state === "seated") && !r.carriedFrom && r.tableIds.length > 0;
}

/**
 * «Ещё не пришли» — откат ошибочного «Пришли» (`crm_reservation_unseat`): сидящие по резерву
 * (не посадка без резерва), приход отметил человек — приход по кассе откатывает «Это другие гости».
 */
export function canUnseat(r: SwapRow & Pick<HallReservation, "cash">): boolean {
  return r.state === "seated" && r.channel !== "walk_in" && !r.carriedFrom && r.cash?.kind !== "arrival";
}

/** «Поменять: 3 ↔ 5, 6». */
export function swapLabel(mine: readonly string[], theirs: readonly string[]): string {
  return `Поменять: ${mine.join(", ")} ↔ ${theirs.join(", ")}`;
}
