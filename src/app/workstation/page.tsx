import { redirect } from "next/navigation";
import { AuthAlert, AuthHeader } from "@/app/(auth)/_components/auth-ui";
import { errorText } from "@/lib/actions/error-text";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { readStation, touchStation, type WorkstationTouch } from "@/lib/workstation/session";
import { WorkstationPin } from "./_components/workstation-pin";
import { WorkstationRequest } from "./_components/workstation-request";

export const dynamic = "force-dynamic";

const CHECK_FAILED = "Не удалось проверить станцию. Обновите страницу";

function CheckFailed({ message }: { message: string }) {
  return (
    <>
      <AuthHeader title="Рабочая станция" />
      <AuthAlert>{message}</AuthAlert>
    </>
  );
}

/**
 * Экран станции. Server Component не пишет cookie, поэтому здесь только
 * читаем состояние; всё, что меняет cookie (забыть ключ, закрыть чужой вход,
 * создать запрос), делает клиент через route handler и server actions.
 */
export default async function WorkstationPage() {
  const supabase = await createClient();

  let sessionId: string | null = null;
  try {
    const { data } = await supabase.auth.getClaims();
    const id = (data?.claims as { session_id?: unknown } | undefined)?.session_id;
    sessionId = typeof id === "string" && id ? id : null;
  } catch {
    sessionId = null;
  }

  let touch: WorkstationTouch = { status: "unknown" };
  const station = await readStation();
  const hasKey = Boolean(station);
  if (hasKey) {
    try {
      touch = await touchStation({ sessionId, rotate: false });
    } catch (error) {
      return <CheckFailed message={errorText(error, CHECK_FAILED)} />;
    }
  }

  if (touch.status !== "ok" && touch.status !== "rotate") {
    const disabled = touch.status === "blocked" || touch.status === "revoked";
    return (
      <WorkstationRequest
        notice={disabled ? "Станция отключена. Зарегистрируйте компьютер заново" : null}
        dropKey={hasKey}
      />
    );
  }

  // Ключ верный. Вход станции уже открыт — сразу в «Зал»; иной вход в
  // браузере станции — остаток прошлого дня, его закроет клиент.
  let stale = false;
  if (sessionId) {
    const { data: context, error: contextError } = await supabase.rpc("workstation_context");
    // Ошибку не принимаем за «входа станции нет»: иначе исправный вход закрылся бы как остаток дня.
    if (contextError) return <CheckFailed message={CHECK_FAILED} />;
    // Вход станции, но другой станции (ключ в браузере сменился) — тоже остаток.
    const contextStation = (context as { stationId?: unknown } | null)?.stationId;
    if (context && contextStation === station?.stationId) redirect("/crm/hall");
    stale = true;
  }

  const admin = createAdminClient();
  const [account, venue] = await Promise.all([
    touch.accountId
      ? admin.from("accounts").select("name").eq("id", touch.accountId).maybeSingle()
      : null,
    touch.venueId
      ? admin.from("venues").select("name").eq("id", touch.venueId).maybeSingle()
      : null,
  ]);
  const title = [account?.data?.name, "Рабочая станция", venue?.data?.name].filter(Boolean).join(" · ");

  return <WorkstationPin title={title} stationName={touch.name ?? null} stale={stale} />;
}
