import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { errorText } from "@/lib/actions/error-text";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { readStation, touchStation, type WorkstationTouch } from "@/lib/workstation/session";
import { WS_KEY_COOKIE } from "@/lib/workstation/cookie-names";
import { STATION_HOME } from "@/lib/workstation/station-paths";
import { ActivationScreen } from "./_components/activation-screen";
import { PinScreen } from "./_components/pin-screen";
import { StationScreen, StationSubtitle, StationTitle } from "./_components/station-top";

export const dynamic = "force-dynamic";

const CHECK_FAILED = "Не удалось проверить станцию. Обновите страницу";

function CheckFailed({ message }: { message: string }) {
  return (
    <StationScreen top="Sheerly · Рабочая станция">
      <StationTitle>Рабочая станция</StationTitle>
      <StationSubtitle className="text-destructive">{message}</StationSubtitle>
    </StationScreen>
  );
}

/**
 * Экран станции. Server Component не пишет cookie, поэтому здесь только
 * читаем состояние; всё, что меняет cookie (забыть ключ, закрыть чужой вход,
 * подключить станцию кодом), делает клиент через route handler и server actions.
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

  // Ключ был, но станцию отключили, заблокировали или не узнали — «Станция
  // отключена» и клетки для нового кода; ключа нет — просто подключение.
  if (touch.status !== "ok" && touch.status !== "rotate") {
    // Битая cookie ключа (не разобралась) — тоже забыть: как неузнанный ключ,
    // но без «Станция отключена» — станции у такого браузера и не было.
    const brokenKey = !hasKey && (await cookies()).has(WS_KEY_COOKIE);
    return <ActivationScreen disabled={hasKey} dropKey={hasKey || brokenKey} />;
  }

  // Ключ верный. Вход станции уже открыт — сразу на «Главную»; иной вход в
  // браузере станции — остаток прошлого дня, его закроет клиент.
  let stale = false;
  let signedIn = false;
  if (sessionId) {
    const { data: context, error: contextError } = await supabase.rpc("workstation_context");
    // Ошибку не принимаем за «входа станции нет»: иначе исправный вход закрылся бы как остаток дня.
    if (contextError) return <CheckFailed message={CHECK_FAILED} />;
    // Вход станции, но другой станции (ключ в браузере сменился) — тоже остаток.
    const contextStation = (context as { stationId?: unknown } | null)?.stationId;
    if (context && contextStation === station?.stationId) {
      // Вход по ПИНу — server action, он меняет cookie, и Next перерисовывает
      // страницу в том же ответе. Редирект здесь оборвал бы приветствие: в этом
      // случае отдаём тот же экран, «Главную» откроет клиент после приветствия.
      // Обычный заход на страницу — сразу на «Главную».
      // Держится на том, что Next 15 при такой перерисовке отдаёт `headers()`
      // запроса действия с заголовком `next-action`. Если это поведение изменится
      // (приветствие снова будет обрываться редиректом), запасной путь — вход по
      // ПИНу через route handler (`/api/workstation/pin`): fetch не перерисовывает
      // страницу, и эта развилка станет не нужна.
      if (!(await headers()).has("next-action")) redirect(STATION_HOME);
      signedIn = true;
    } else {
      stale = true;
    }
  }

  const venue = touch.venueId
    ? await createAdminClient().from("venues").select("name").eq("id", touch.venueId).maybeSingle()
    : null;
  const top = ["Рабочая станция", touch.name, venue?.data?.name].filter(Boolean).join(" · ");

  return <PinScreen top={top} stale={stale} signedIn={signedIn} />;
}
