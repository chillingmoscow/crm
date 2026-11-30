import { redirect } from "next/navigation";
import { AuthAlert, AuthHeader } from "@/app/(auth)/_components/auth-ui";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { readStation, touchStation, type WorkstationTouch } from "@/lib/workstation/session";
import { WorkstationPin } from "./_components/workstation-pin";
import { WorkstationRequest } from "./_components/workstation-request";

export const dynamic = "force-dynamic";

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
  const hasKey = Boolean(await readStation());
  if (hasKey) {
    try {
      touch = await touchStation({ sessionId, rotate: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      return (
        <>
          <AuthHeader title="Рабочая станция" />
          <AuthAlert>{/[а-яё]/i.test(message) ? message : "Не удалось проверить станцию. Обновите страницу"}</AuthAlert>
        </>
      );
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
    const { data: context } = await supabase.rpc("workstation_context");
    if (context) redirect("/crm/hall");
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
