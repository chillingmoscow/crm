import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { closeStationSession, touchStation } from "@/lib/workstation/session";
import { crossSite } from "@/lib/workstation/same-origin";

/** session_id входа в этом браузере по проверенному токену; `null`, если входа нет или проверить не удалось. */
async function currentSessionId(): Promise<string | null> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.getClaims();
    if (error || !data) return null;
    const id = (data.claims as { session_id?: unknown }).session_id;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

/**
 * Сигнал присутствия станции: проверяет ключ, при необходимости меняет его и
 * отвечает `{ status }`. Временный сбой — 503 `{ status: "error" }`: клиент
 * просто повторит на следующем тике и никого не выходит из работы.
 */
export async function POST(request: NextRequest) {
  if (crossSite(request)) {
    return NextResponse.json({ error: "Запрос отклонён" }, { status: 403 });
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return NextResponse.json({ error: "Неверный формат запроса" }, { status: 415 });
  }

  const sessionId = await currentSessionId();
  let status: string;
  try {
    status = (await touchStation({ sessionId, rotate: true })).status;
  } catch (error) {
    console.error("workstation heartbeat", error instanceof Error ? error.message : error);
    return NextResponse.json({ status: "error" }, { status: 503 });
  }

  if (status === "blocked" || status === "revoked" || status === "unknown") {
    // Вход станции в этом браузере закрываем; сбой закрытия не мешает ответу —
    // клиент всё равно уйдёт на /workstation, а страница повторит выход.
    if (sessionId) await closeStationSession("manual");
  }
  return NextResponse.json({ status });
}
