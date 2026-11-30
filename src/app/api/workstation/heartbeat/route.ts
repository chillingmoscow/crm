import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { closeStationSession, currentStationSessionId, touchStation } from "@/lib/workstation/session";
import { crossSite } from "@/lib/workstation/same-origin";

/**
 * Сигнал присутствия станции: проверяет ключ, при необходимости меняет его и
 * отвечает `{ status }`. Временный сбой — 503 `{ status: "error" }`: клиент
 * просто повторит на следующем тике и никого не выходит из работы.
 *
 * `ended` — ключ верный, но вход станции в этом браузере уже закончился
 * (рабочий день сменился, вход закрыли на другом устройстве, выход везде):
 * клиент уходит на /workstation, а тот закрывает остаток как конец дня.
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
    return NextResponse.json({ status });
  }

  if (sessionId) {
    try {
      const supabase = await createClient();
      const { data, error } = await supabase.rpc("workstation_context");
      // Только явный null — «входа станции нет». Ошибку за конец входа не принимаем:
      // иначе сбой базы выкидывал бы людей из работы.
      if (error) throw new Error(error.message);
      if (data === null) return NextResponse.json({ status: "ended" });
    } catch (error) {
      console.error("workstation heartbeat context", error instanceof Error ? error.message : error);
      return NextResponse.json({ status: "error" }, { status: 503 });
    }
  }
  return NextResponse.json({ status });
}
