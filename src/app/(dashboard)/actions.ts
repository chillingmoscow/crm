"use server";

import { cookies } from "next/headers";
import { createClient, getCachedWorkstationState } from "@/lib/supabase/server";
import { WS_KEY_COOKIE } from "@/lib/workstation/cookie-names";
import { revalidatePath } from "next/cache";

export async function switchVenue(
  venueId: string
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован" };
  // Станция работает строго в своём заведении; профиль общий с телефоном,
  // и смена заведения здесь переключила бы его и там.
  // Вход станции бывает только в браузере с ключом станции (иначе его
  // закрывает dashboard-layout), поэтому обычный телефон не проверяем.
  if ((await cookies()).has(WS_KEY_COOKIE)) {
    const station = await getCachedWorkstationState();
    if (station.kind === "station") return { error: "На рабочей станции заведение не меняется" };
    if (station.kind === "error") return { error: "Не удалось сменить заведение. Попробуйте ещё раз" };
  }

  // Verify user has access to this venue
  const { data: access } = await supabase
    .from("user_venue_roles")
    .select("id")
    .eq("user_id", user.id)
    .eq("venue_id", venueId)
    .eq("status", "active")
    .maybeSingle();

  if (!access) return { error: "Нет доступа к этому заведению" };

  const { error } = await supabase
    .from("profiles")
    .update({ active_venue_id: venueId })
    .eq("id", user.id);

  if (error) return { error: error.message };

  revalidatePath("/", "layout");
  return { error: null };
}
