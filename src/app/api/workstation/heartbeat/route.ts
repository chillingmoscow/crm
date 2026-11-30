import { NextResponse, type NextRequest } from "next/server";
import { closeStationSession, currentStationSessionId, touchStation } from "@/lib/workstation/session";
import { crossSite } from "@/lib/workstation/same-origin";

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

  const sessionId = await currentStationSessionId();
  let status: string;
  try {
    status = (await touchStation({ sessionId, rotate: true })).status;
  } catch (error) {
    console.error("workstation heartbeat", error instanceof Error ? error.message : error);
    return NextResponse.json({ status: "error" }, { status: 503 });
  }

  if (status === "blocked" || status === "revoked" || status === "unknown") {
    // Вход в этом браузере закрываем; сбой закрытия не мешает ответу — клиент
    // всё равно уйдёт на /workstation. Причина всегда "manual": база принимает
    // для закрытия входа только manual и day_end ("revoked"/"blocked" есть лишь
    // в check таблицы, а функция закрытия их отклоняет), настоящую причину
    // блокировки или отзыва база пишет в станцию сама.
    if (sessionId) await closeStationSession("manual");
  }
  return NextResponse.json({ status });
}
