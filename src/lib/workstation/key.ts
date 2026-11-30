import { createHash, randomBytes } from "node:crypto";

/**
 * Ключ рабочей станции: cookie `ws_key` = `<id станции>.<секрет>`.
 *
 * Секрет знает только браузер станции; в базу уходит его sha256 (`hashSecret`),
 * сам секрет туда не попадает. Модуль без зависимостей от Next — его гоняют
 * под `node --test`, а серверная часть живёт в `session.ts`.
 */
export const WS_KEY_COOKIE = "ws_key";
/** Заявка на регистрацию станции, пока управляющий её не одобрил. */
export const WS_REQUEST_COOKIE = "ws_req";
/** 400 дней — предел срока cookie в браузерах. */
export const WS_KEY_MAX_AGE = 400 * 24 * 60 * 60;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 32 случайных байта, base64url (43 символа). */
export function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** sha256 hex — в том виде, в каком ключ хранит база. */
export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

export function formatStationCookie(stationId: string, secret: string): string {
  return `${stationId}.${secret}`;
}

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

export function stationCookieOptions(): {
  httpOnly: true;
  secure: boolean;
  sameSite: "lax";
  path: "/";
  maxAge: number;
} {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: WS_KEY_MAX_AGE,
  };
}

export { sessionIdFromAccessToken } from "../auth/jwt.ts";
