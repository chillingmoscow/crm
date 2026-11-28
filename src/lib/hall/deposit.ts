import { tableBounds } from "./table-period.ts";
import type { HallTable } from "./types.ts";

/**
 * Начатые часы отрезка брони за столом для депозита — зеркало
 * `private.crm_deposit_stint_hours` (421), общие примеры — `deposit.vectors.json`.
 * Отрезок — по правилу периода стола (`tableBounds`) в его «бронь»-прочтении: от
 * начала брони или с момента, когда стол взят (`sinceMin`), до конца брони, а у
 * стола, отпущенного пересадкой, — не дольше пересадки (`releasedMin`). От прихода
 * не зависит: опоздание депозит не снижает, ранний приход не увеличивает.
 */
export function depositStintHours(startMin: number, durationMin: number, sinceMin: number | null, releasedMin: number | null): number {
  const b = tableBounds({ state: "booked", startMin, durationMin, arrivedMin: null, finishedMin: null }, sinceMin);
  const to = releasedMin === null ? b.to : Math.min(b.to, releasedMin);
  return Math.ceil(Math.max(0, to - b.from) / 60);
}

/** Стол брони для депозита: с какого момента взят и когда отпущен пересадкой (null — текущий). */
export type DepositTableRow = { table: HallTable; sinceMin: number | null; releasedMin: number | null };

/**
 * Депозит — как `private.crm_reservation_deposit` (421): по каждому столу брони за
 * VIP — цена часа × начатые часы его отрезка (`depositStintHours`). Пересадка с VIP
 * оставляет часы брони за VIP до пересадки, на VIP — считает с момента пересадки.
 */
export function depositForTables(booking: { startMin: number; durationMin: number }, rows: DepositTableRow[]): number {
  let sum = 0;
  for (const row of rows) {
    if (!row.table.isVip || row.table.vipHourPrice == null) continue;
    sum += row.table.vipHourPrice * depositStintHours(booking.startMin, booking.durationMin, row.sinceMin, row.releasedMin);
  }
  return sum;
}

/** Депозит новой брони: все столы — на всё её время. */
export function depositFor(tables: HallTable[], durationMin: number): number {
  return depositForTables({ startMin: 0, durationMin }, tables.map((table) => ({ table, sinceMin: null, releasedMin: null })));
}
