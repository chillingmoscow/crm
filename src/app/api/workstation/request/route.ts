import { NextResponse, type NextRequest } from "next/server";
import { errorText } from "@/lib/actions/error-text";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  WS_KEY_COOKIE,
  WS_REQUEST_COOKIE,
  formatStationCookie,
  hashSecret,
  newSecret,
  parseStationCookie,
  stationCookieOptions,
} from "@/lib/workstation/key";
import { clientIp } from "@/lib/workstation/ip";

/** Запрос действует 10 минут; cookie держим 15 — с запасом, истечение решает база. */
const REQUEST_MAX_AGE = 15 * 60;

function requestCookieOptions() {
  return { ...stationCookieOptions(), maxAge: REQUEST_MAX_AGE };
}

/** Запрос с чужого сайта отклоняем: браузер сообщает источник в Sec-Fetch-Site. */
function crossSite(request: NextRequest): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return true;
  // Origin, если он есть, должен быть адресом самого приложения.
  const origin = request.headers.get("origin");
  if (origin !== null) {
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    try {
      if (!host || new URL(origin).host !== host) return true;
    } catch {
      return true;
    }
  }
  return false;
}

function forbidden() {
  return NextResponse.json({ error: "Запрос отклонён" }, { status: 403 });
}

function fail(error: unknown, fallback: string, status = 500) {
  const message = errorText(error, fallback);
  // Лимиты базы («Слишком много запросов…») — не сбой сервера.
  return NextResponse.json({ error: message }, { status: message === fallback ? status : 400 });
}

/** Создать запрос на регистрацию станции: `{ name }` → `{ code, expiresAt }`. */
export async function POST(request: NextRequest) {
  if (crossSite(request)) return forbidden();
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return NextResponse.json({ error: "Неверный формат запроса" }, { status: 415 });
  }
  let name = "";
  try {
    const body: unknown = await request.json();
    const raw = body && typeof body === "object" ? (body as { name?: unknown }).name : null;
    name = typeof raw === "string" ? raw.trim() : "";
  } catch {
    // пустое тело — ниже ответим про название
  }
  if (name.length < 1 || name.length > 60) {
    return NextResponse.json({ error: "Название станции — от 1 до 60 символов" }, { status: 400 });
  }

  const pollSecret = newSecret();
  const { data, error } = await createAdminClient().rpc("workstation_request_create", {
    p_name: name,
    p_ip: clientIp(request.headers),
    p_poll_hash: hashSecret(pollSecret),
  });
  if (error) return fail(error, "Не удалось отправить запрос");

  const row = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  if (typeof row.requestId !== "string" || typeof row.code !== "string") {
    return NextResponse.json({ error: "Не удалось отправить запрос" }, { status: 500 });
  }

  const res = NextResponse.json({ code: row.code, expiresAt: row.expiresAt });
  res.cookies.set(WS_REQUEST_COOKIE, formatStationCookie(row.requestId, pollSecret), requestCookieOptions());
  return res;
}

/** Опрос запроса: `{ status }`. При `approved` ставит ключ станции и снимает cookie запроса. */
export async function GET(request: NextRequest) {
  if (crossSite(request)) return forbidden();
  const req = parseStationCookie(request.cookies.get(WS_REQUEST_COOKIE)?.value);
  if (!req) return NextResponse.json({ status: "expired" });

  // Секрет ключа появляется только здесь; в базу уходит его хеш, в cookie — сам секрет.
  const keySecret = newSecret();
  const { data, error } = await createAdminClient().rpc("workstation_request_poll", {
    p_request: req.stationId,
    p_poll_hash: hashSecret(req.secret),
    p_key_hash: hashSecret(keySecret),
  });
  if (error) return fail(error, "Не удалось проверить запрос");

  const row = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const status = typeof row.status === "string" ? row.status : "expired";

  if (status === "approved" && typeof row.workstationId === "string") {
    const res = NextResponse.json({ status });
    res.cookies.set(WS_KEY_COOKIE, formatStationCookie(row.workstationId, keySecret), stationCookieOptions());
    res.cookies.delete(WS_REQUEST_COOKIE);
    return res;
  }

  const res = NextResponse.json({ status: status === "pending" ? "pending" : status === "rejected" ? "rejected" : "expired" });
  if (status !== "pending") res.cookies.delete(WS_REQUEST_COOKIE);
  return res;
}
