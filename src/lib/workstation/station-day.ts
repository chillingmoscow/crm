import "server-only";

import { cache } from "react";

import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { getCachedWorkstationState } from "@/lib/supabase/server";

/**
 * Заведение и рабочий день станции. Дата — та же, что у сессии станции
 * (`private.ws_context` → `crm_venue_today`), пояс и начало дня — как
 * `private.crm_hall_clock`: настройки продаж, иначе пояс заведения и 9 утра.
 */
export type StationDay = {
  venueId: string;
  venueName: string;
  businessDate: string;
  timezone: string;
  dayStartHour: number;
};

/** Заведение входа станции; вне станции — ошибка с текстом для блока. */
export async function stationVenue(): Promise<{ venueId: string; venueName: string }> {
  const state = await getCachedWorkstationState();
  if (state.kind !== "station") throw new Error("Доступно только на рабочей станции");
  return { venueId: state.context.venueId, venueName: state.context.venueName };
}

/** Один раз на запрос: шапка и блок задач страницы читают одно и то же. */
export const stationDay = cache(async (): Promise<StationDay> => {
  const { venueId, venueName } = await stationVenue();
  // Заведение подтверждено сессией станции — дальше служебный клиент: функция
  // рабочей даты доступна только ему, настройки продаж станции не видны.
  const admin = asLooseDb(createAdminClient());
  const [date, venue, settings] = await Promise.all([
    admin.rpc("crm_venue_business_date", { p_venue: venueId }),
    admin.from<{ timezone: string | null }>("venues").select("timezone").eq("id", venueId).maybeSingle(),
    admin.from<{ timezone: string | null; day_start_hour: number | null }>("sales_settings").select("timezone, day_start_hour").eq("venue_id", venueId).maybeSingle(),
  ]);
  if (date.error || typeof date.data !== "string") throw new Error("Не удалось узнать рабочий день заведения");
  if (venue.error || settings.error) throw new Error("Не удалось загрузить настройки заведения");
  return {
    venueId,
    venueName,
    businessDate: date.data,
    timezone: settings.data?.timezone || venue.data?.timezone || "Europe/Moscow",
    dayStartHour: settings.data?.day_start_hour ?? 9,
  };
});
