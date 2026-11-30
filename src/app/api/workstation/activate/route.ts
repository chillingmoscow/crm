import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { errorText } from "@/lib/actions/error-text";
import { createAdminClient } from "@/lib/supabase/admin";
import { normalizeActivationCode } from "@/lib/workstation/activation-code";
import { clientIp } from "@/lib/workstation/ip";
import {
  WS_KEY_COOKIE,
  formatStationCookie,
  hashSecret,
  newSecret,
  stationCookieOptions,
} from "@/lib/workstation/key";
import { crossSite } from "@/lib/workstation/same-origin";

const NOT_FITTING = "Код не подошёл";
const FAILED = "Не удалось подключить станцию";

/**
 * Подключение компьютера кодом с экрана управляющего. Секрет ключа рождается
 * здесь, в базу уходят только хэши кода и ключа; cookie `ws_key` ставится
 * лишь после того, как база приняла код.
 */
export async function POST(request: NextRequest) {
  if (crossSite(request)) {
    return NextResponse.json({ error: "Запрос отклонён" }, { status: 403 });
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return NextResponse.json({ error: "Неверный формат запроса" }, { status: 415 });
  }

  const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
  const code = typeof body?.code === "string" ? normalizeActivationCode(body.code) : null;
  // Мусор вместо кода в базу не отправляем и промахом не считаем.
  if (!code) return NextResponse.json({ error: NOT_FITTING }, { status: 400 });

  const secret = newSecret();
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("workstation_activate", {
    p_code_hash: hashSecret(code),
    p_key_hash: hashSecret(secret),
    p_ip: clientIp(request.headers),
  });
  if (error) {
    console.error("workstation activate", error.message);
    return NextResponse.json({ error: errorText(error, FAILED) }, { status: 500 });
  }

  const row = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  if (typeof row.error === "string") return NextResponse.json({ error: row.error }, { status: 400 });
  const stationId = typeof row.stationId === "string" ? row.stationId : null;
  if (!stationId) return NextResponse.json({ error: FAILED }, { status: 500 });

  const store = await cookies();
  store.set(WS_KEY_COOKIE, formatStationCookie(stationId, secret), stationCookieOptions());
  return NextResponse.json({
    name: typeof row.name === "string" ? row.name : "",
    venueName: typeof row.venueName === "string" ? row.venueName : "",
  });
}
