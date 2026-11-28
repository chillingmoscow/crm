import type { HallTable } from "./types.ts";

/** Отрезок брони за столом, минуты: [fromMin, toMin). */
export type DepositStint = { table: HallTable; fromMin: number; toMin: number };

/**
 * Депозит — как `private.crm_reservation_deposit` (421): по каждому отрезку брони
 * за VIP-столом — цена часа × начатые часы отрезка. Пересадка с VIP оставляет
 * часы за VIP, на VIP — считает с момента пересадки.
 */
export function depositForStints(stints: DepositStint[]): number {
  let sum = 0;
  for (const s of stints) {
    if (!s.table.isVip || s.table.vipHourPrice == null) continue;
    sum += s.table.vipHourPrice * Math.ceil(Math.max(0, s.toMin - s.fromMin) / 60);
  }
  return sum;
}

/** Депозит новой брони: все столы — на всё её время. */
export function depositFor(tables: HallTable[], durationMin: number): number {
  return depositForStints(tables.map((table) => ({ table, fromMin: 0, toMin: durationMin })));
}
