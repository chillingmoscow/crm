import type { HallDayReservation } from "./map.ts";
import { hallScope } from "./overview.ts";
import type { HallPeriod } from "./period.ts";
import type { HallTable } from "./types.ts";

/** Резервы одной даты периода; `date` — рабочая дата заведения. */
export type HallPeriodDay = { date: string; reservations: HallDayReservation[] };
/** Ответ `loadHallPeriod`: резервы по датам и столы периода (в том числе архивные). */
export type HallPeriodData = { from: string; to: string; days: HallPeriodDay[]; tables: HallTable[] };

/** Строка «Списка» за период: резерв и его рабочая дата. */
export type PeriodRow = HallDayReservation & { listDate: string };

/**
 * Строки «Списка» за период: по датам, внутри даты — по времени. Дата, которая сейчас
 * открыта на экране (`live`), берётся из неё: она свежее ответа за период (команды и события
 * канала приходят в неё сразу). Залы (`hallIds`) — как в остальных видах: резерв виден, если
 * хоть один его стол в выбранном зале. Резервы вне периода отбрасываются.
 */
export function periodRows(
  data: HallPeriodData | null,
  live: { businessDate: string; reservations: HallDayReservation[]; tables: HallTable[] },
  period: HallPeriod,
  hallIds: readonly string[] | null,
): PeriodRow[] {
  const byDate = new Map<string, HallDayReservation[]>();
  for (const d of data?.days ?? []) if (d.date >= period.from && d.date <= period.to) byDate.set(d.date, d.reservations);
  if (live.businessDate >= period.from && live.businessDate <= period.to) byDate.set(live.businessDate, live.reservations);
  const tables = new Map<string, HallTable>();
  for (const t of data?.tables ?? []) tables.set(t.id, t);
  for (const t of live.tables) tables.set(t.id, t);
  const all = [...tables.values()];
  const rows: PeriodRow[] = [];
  for (const date of [...byDate.keys()].sort()) {
    const scoped = hallScope(all, byDate.get(date)!, hallIds).reservations;
    for (const r of [...scoped].sort((a, b) => a.startMin - b.startMin || a.id.localeCompare(b.id))) rows.push({ ...r, listDate: date });
  }
  return rows;
}
