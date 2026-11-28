import type { HallTable } from "./types.ts";

/** Депозит: по каждому VIP-столу цена часа × число начатых часов. */
export function depositFor(tables: HallTable[], durationMin: number): number {
  const hours = Math.ceil(durationMin / 60);
  let sum = 0;
  for (const t of tables) {
    if (t.isVip && t.vipHourPrice != null) sum += t.vipHourPrice * hours;
  }
  return sum;
}
