/**
 * Имя и разбор cookie ключа рабочей станции. Отдельно от `key.ts`: тот тянет
 * `node:crypto`, а имя и разбор ключа нужны и middleware (edge).
 */
export const WS_KEY_COOKIE = "ws_key";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Ключ станции `<id станции>.<секрет>` или `null`, если cookie нет или она
 * битая. «Браузер станции» решаем только по разобранному ключу: битая cookie
 * не должна уводить с формы входа на экран станции.
 */
export function parseStationCookie(
  value: string | undefined,
): { stationId: string; secret: string } | null {
  if (!value) return null;
  const dot = value.indexOf(".");
  if (dot < 0) return null;
  const stationId = value.slice(0, dot);
  const secret = value.slice(dot + 1);
  if (!UUID_RE.test(stationId) || !secret) return null;
  return { stationId, secret };
}
