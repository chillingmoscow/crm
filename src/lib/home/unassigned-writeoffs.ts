import { writeoffPoolKey, writeoffPoolState, type WriteoffPoolAssignment, type WriteoffPoolDoc } from "../stock/writeoff-pools.ts";

/** Акт из зеркала Quick Resto — только поля, по которым решается, разнесён ли он. */
export type UnassignedDocRow = {
  venue_id: string;
  external_id: number | string;
  missing_at: string | null;
  business_date: string;
  processed: boolean | null;
  kind: WriteoffPoolDoc["payload"]["kind"];
  lines: WriteoffPoolDoc["payload"]["lines"] | null;
};
export type UnassignedMarkRow = {
  venue_id: string;
  external_id: number | string;
  pool: WriteoffPoolAssignment["pool"];
  department_id: string | null;
  employee_id: string | null;
};

/**
 * Сколько проведённых списаний без плательщика в каждом месяце, старые месяцы сверху. Считает
 * тем же правилом, что журнал и расчёт удержания; закрытые месяцы зарплаты пропускаются — там
 * удержание уже не пересчитать.
 */
export function unassignedByMonth(
  docs: readonly UnassignedDocRow[],
  marks: readonly UnassignedMarkRow[],
  opts: { activeDepartments: ReadonlySet<string>; closedMonths: ReadonlySet<string> },
): Array<{ month: string; count: number }> {
  const byAct = new Map(
    marks.map((m) => [
      writeoffPoolKey(m.venue_id, Number(m.external_id)),
      {
        venue_id: m.venue_id,
        external_id: Number(m.external_id),
        pool: m.pool,
        key: m.pool === "department" ? m.department_id : m.employee_id,
      } satisfies WriteoffPoolAssignment,
    ]),
  );
  const counts = new Map<string, number>();
  for (const d of docs) {
    const month = d.business_date.slice(0, 7);
    if (opts.closedMonths.has(month)) continue;
    const external_id = Number(d.external_id);
    const state = writeoffPoolState(
      {
        venue_id: d.venue_id,
        external_id,
        missing_at: d.missing_at,
        payload: { processed: d.processed === true, kind: d.kind, lines: d.lines ?? [] },
      },
      byAct.get(writeoffPoolKey(d.venue_id, external_id)),
      { activeDepartments: opts.activeDepartments },
    );
    if (state === "unassigned" || state === "needs_check") counts.set(month, (counts.get(month) ?? 0) + 1);
  }
  return [...counts].map(([month, count]) => ({ month, count })).sort((a, b) => a.month.localeCompare(b.month));
}
