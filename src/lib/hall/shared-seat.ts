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
 * Кто на столе: сидящие (по приходу; без имени — одно «гости») и время резерва,
 * который стол держит — начнётся ближе 30 минут или раньше, чем уйдут те, кого
 * сажают (`untilMin`). `excludeId` — резерв, который как раз сажают.
 */
export function sharedAt<R extends HallReservation>(
  table: { id: string; code: string }, rs: readonly R[], nowMin: number, name: (r: R) => string | null,
  opts: { excludeId?: string; untilMin?: number } = {},
): SharedTable {
  const until = Math.max(nowMin + HELD_WITHIN_MIN, opts.untilMin ?? 0);
  const mine = rs.filter((r) => r.id !== opts.excludeId && r.tableIds.includes(table.id));
  const names = mine.filter((r) => r.state === "seated")
    .sort((a, b) => (a.arrivedMin ?? a.startMin) - (b.arrivedMin ?? b.startMin))
    .map((r) => name(r));
  // Посадки без имени — одним словом, сколько бы их ни было.
  const named = names.filter((n): n is string => n !== null);
  const seated = named.length < names.length ? [...named, named.length ? "ещё гости" : "гости"] : named;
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

/**
 * Вопрос перед «Пришли», пересадкой и перетаскиванием: занят ли стол компанией,
 * держит ли резерв, открыт ли заказ на кассе (`cashier` — `cashierSeatQuestion`).
 * null — спрашивать не о чем.
 */
export function seatWarning(
  tables: readonly SharedTable[], cashier: string | null, verb = "посадить",
): { title: string; description: string } | null {
  const text = sharedSeatText(tables);
  if (!text && !cashier) return null;
  const many = tables.length > 1;
  const codes = tables.map((t) => t.code).join(", ");
  const seated = tables.some((t) => t.seated.length > 0);
  const title = seated ? `За ${many ? "столами" : "столом"} ${codes} уже сидят`
    : text ? `${many ? "Столы" : "Стол"} ${codes} ${many ? "держат" : "держит"} резерв`
      : many ? "Столы заняты по кассе" : `Стол ${codes} занят по кассе`;
  if (!text) return { title, description: cashier! };
  // Заказ на кассе у стола с гостями — их же: второй раз о нём не говорим.
  const order = cashier && !seated ? cashier.replace(` Всё равно ${verb}?`, "") : null;
  return { title, description: `${[order, text].filter(Boolean).join(" ")} Всё равно ${verb}?` };
}
