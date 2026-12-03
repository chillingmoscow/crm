import { formatClock } from "./time.ts";
import type { HallReservation } from "./types.ts";

/**
 * Несколько компаний за одним столом (миграция 499): фактическая посадка (без
 * резерва, «Пришли», пересадка) на занятый стол не запрещается, а спрашивается.
 */
export type SharedTable = { code: string; seated: string[]; heldAt: string | null };

/** Резерв ближе этого (или уже ждут) — стол он «держит». */
export const HELD_WITHIN_MIN = 30;

/**
 * Кто на столе: сидящие (по приходу, без имени — «гости») и время резерва,
 * который стол держит — начнётся ближе 30 минут или раньше, чем уйдут те, кого
 * сажают (`untilMin`). `excludeId` — резерв, который как раз сажают.
 */
export function sharedAt<R extends HallReservation>(
  table: { id: string; code: string }, rs: readonly R[], nowMin: number, name: (r: R) => string | null,
  opts: { excludeId?: string; untilMin?: number } = {},
): SharedTable {
  const until = Math.max(nowMin + HELD_WITHIN_MIN, opts.untilMin ?? 0);
  const mine = rs.filter((r) => r.id !== opts.excludeId && r.tableIds.includes(table.id));
  const seated = mine.filter((r) => r.state === "seated")
    .sort((a, b) => (a.arrivedMin ?? a.startMin) - (b.arrivedMin ?? b.startMin))
    .map((r) => name(r) ?? "гости");
  const held = mine.filter((r) => r.state === "booked" && r.startMin < until && r.startMin + r.durationMin > nowMin)
    .sort((a, b) => a.startMin - b.startMin)[0];
  return { code: table.code, seated, heldAt: held ? formatClock(held.startMin) : null };
}

/** Что сказать о столах перед посадкой, без самого вопроса; null — столы свободны. */
export function sharedSeatText(tables: readonly SharedTable[]): string | null {
  const lines = tables.flatMap((t) => [
    t.seated.length ? `Стол ${t.code}: уже сидят ${t.seated.join(", ")}.` : null,
    t.heldAt ? `Стол ${t.code} держит резерв на ${t.heldAt}.` : null,
  ]).filter(Boolean);
  return lines.length ? lines.join(" ") : null;
}

export function sharedSeatQuestion(tables: readonly SharedTable[], verb = "посадить"): string | null {
  const text = sharedSeatText(tables);
  return text ? `${text} Всё равно ${verb}?` : null;
}
