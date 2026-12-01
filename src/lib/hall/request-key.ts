import { createHash } from "node:crypto";

/**
 * Ключ запроса посадки из подсказки станции «это резерв?»: из `seat-alert:<резерв>:<ревизия>`
 * и того, кто вошёл. Один и тот же на повтор (обрыв сети, перезагрузка при выкатке) — база
 * вернёт прежний ответ, а не «резерв изменился»; у другого сотрудника и после любой правки
 * резерва (ревизия) — другой. Вид UUID v5 — `crm_reservation_command` принимает только uuid.
 */
export function seatAlertRequest(reservationId: string, revision: number, userId: string): string {
  const h = createHash("sha256").update(`seat-alert:${reservationId}:${revision}:${userId}`).digest("hex");
  const variant = ((parseInt(h[16], 16) & 3) | 8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
