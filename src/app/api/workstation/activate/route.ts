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
import { closeStationSession } from "@/lib/workstation/session";

const NOT_FITTING = "Код не подошёл";
const MAX_BODY = 1024;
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

  const length = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(length) && length > MAX_BODY) {
    return NextResponse.json({ error: "Запрос слишком большой" }, { status: 413 });
  }
  // content-length можно не прислать или соврать: читаем не больше предела.
  const raw = await readLimited(request, MAX_BODY);
  if (raw === null) return NextResponse.json({ error: "Запрос слишком большой" }, { status: 413 });
  let body: { code?: unknown } | null = null;
  try {
    body = JSON.parse(raw) as { code?: unknown } | null;
  } catch {
    body = null;
  }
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
  if (typeof row.error === "string") {
    return NextResponse.json({ error: row.error }, { status: row.error.startsWith("Слишком много") ? 429 : 400 });
  }
  const stationId = typeof row.stationId === "string" ? row.stationId : null;
  if (!stationId) return NextResponse.json({ error: FAILED }, { status: 500 });

  // Вход, оставшийся в браузере (и ключ другой станции), закрываем до нового ключа:
  // иначе получилось бы «ключ B + вход A», и dashboard-layout заблокировал бы станцию A.
  // Не бросает; выход пишет cookie в тот же ответ, что и новый ключ ниже.
  await closeStationSession("manual");
  const store = await cookies();
  store.set(WS_KEY_COOKIE, formatStationCookie(stationId, secret), stationCookieOptions());
  return NextResponse.json({
    name: typeof row.name === "string" ? row.name : "",
    venueName: typeof row.venueName === "string" ? row.venueName : "",
  });
}

/** Тело запроса строкой; `null`, если оно длиннее предела. */
async function readLimited(request: NextRequest, max: number): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
