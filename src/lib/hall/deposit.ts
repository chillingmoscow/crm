import { tableBounds } from "./table-period.ts";
import type { HallTable } from "./types.ts";

/**
 * Начатые часы отрезка брони за столом для депозита — зеркало
 * `private.crm_deposit_stint_hours` (425), общие примеры — `deposit.vectors.json`.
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

/**
 * Депозит новой брони — как `private.crm_reservation_deposit` (425) без пересадок:
 * по каждому VIP-столу цена часа × начатые часы брони (`depositStintHours`).
 * Депозит после пересадки клиент не предсказывает — его считает база.
 */
export function depositFor(tables: HallTable[], durationMin: number): number {
  let sum = 0;
  for (const table of tables) {
    if (!table.isVip || table.vipHourPrice == null) continue;
    sum += table.vipHourPrice * depositStintHours(0, durationMin, null, null);
  }
  return sum;
}
