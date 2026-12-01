/**
 * Что перечитывать на экране «Резервов» по событию. День на экране — по любому событию
 * заведения. Период «Неделя / Месяц» (`rangeRevision` в `useHallDay`) — только когда могли
 * поменяться резервы или столы любого дня: событие резервов (канал, пульс `reservations`), своя
 * команда, переподключение / возврат на вкладку и опрос без живого канала. Заказы кассы
 * (канал `venue_table_orders`, пульс `orders`, до двух раз в минуту) период не трогают: в нём
 * заказов нет. Чистый модуль.
 */

import type { PulseSection } from "../workstation/pulse.ts";

export type HallChange =
  /** Пульс заведения; `null` — подписка (пере)подключилась: перечитать всё. */
  | { kind: "pulse"; section: PulseSection | null }
  | { kind: "realtime"; table: "reservations" | "venue_table_orders" }
  /** Своя удачная команда резерва (любая дата). */
  | { kind: "command" }
  /** Подписка подключилась, вкладка снова видна, опрос без живого канала. */
  | { kind: "resync" };

/** Перечитать день на экране. */
export function refreshesHallDay(c: HallChange): boolean {
  if (c.kind === "pulse") return c.section === null || c.section === "reservations" || c.section === "orders";
  return true;
}

/** Перечитать период «Неделя / Месяц». */
export function changesHallRange(c: HallChange): boolean {
  switch (c.kind) {
    case "pulse":
      return c.section === null || c.section === "reservations";
    case "realtime":
      return c.table === "reservations";
    case "command":
    case "resync":
      return true;
  }
}
