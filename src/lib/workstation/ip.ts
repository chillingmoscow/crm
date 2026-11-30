import { isIP } from "node:net";

/**
 * Внешний адрес клиента для функций станции, которые принимают `p_ip`.
 *
 * Сначала `x-real-ip` — его ставит наш вход (Traefik в Coolify) и клиент его
 * не подделает. Иначе — последний адрес `x-forwarded-for`: его дописал
 * ближайший к нам прокси, а первые адреса присылает сам клиент. Не адрес —
 * `null` (база считает такие попытки в одной общей корзине).
 */
export function clientIp(h: Headers): string | null {
  const real = h.get("x-real-ip")?.trim();
  const forwarded = h.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  const ip = (real || forwarded || "").slice(0, 64);
  return ip && isIP(ip) ? ip : null;
}
