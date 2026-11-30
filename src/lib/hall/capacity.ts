import type { HallTable } from "./types.ts";

/**
 * Как компания садится за стол.
 * - `sized` — по размеру: гостей не больше комфортной вместимости и стол не пустует;
 * - `roomy` — стол сильно больше компании: сажать можно (не терять гостей, когда мест
 *   нет), но лучше предупредить, что при случае пересадим;
 * - `crowded` — больше комфортной, но в пределах максимума: будет тесно, нужна
 *   подсказка стола («подставить стул»);
 * - `over` — больше максимума.
 *
 * «От» у стола нет: за стол на четверых можно посадить и одного (Павел, 29.11.2026).
 */
export type TableFit = "sized" | "roomy" | "crowded" | "over";

/** Большим стол считается, если компания занимает не больше половины комфортных мест. */
const ROOMY_FROM = 4;

export function tableFit(table: Pick<HallTable, "comfortGuests" | "maxGuests">, party: number): TableFit {
  if (party > table.maxGuests) return "over";
  if (party > table.comfortGuests) return "crowded";
  if (table.comfortGuests >= ROOMY_FROM && party * 2 <= table.comfortGuests) return "roomy";
  return "sized";
}

/** «3», «3 · до 4»: комфортная вместимость и, если больше, максимум. */
export function capacityText(table: Pick<HallTable, "comfortGuests" | "maxGuests">): string {
  return table.comfortGuests >= table.maxGuests
    ? String(table.maxGuests)
    : `${table.comfortGuests} · до ${table.maxGuests}`;
}
