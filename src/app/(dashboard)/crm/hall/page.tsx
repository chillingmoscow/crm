import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Store } from "lucide-react";
import { PageFrame } from "@/components/shared/page-frame";
import { EmptyState } from "@/components/ui/empty-state";
import { unwrapAction } from "@/lib/actions/result";
import { venueBusinessDateNow } from "@/lib/hall/venue-clock";
import { validDate } from "@/lib/sales/time";
import { asLooseDb } from "@/lib/supabase/loose";
import {
  createClient,
  getCachedActiveVenueId,
  getCachedPermissionChecker,
  getCachedUser,
} from "@/lib/supabase/server";
import { readOverviewOpen } from "@/lib/ui/overview-pref-server";
import { OVERVIEW_KEYS } from "@/lib/ui/overview-pref";
import type { GuestHit } from "@/lib/hall/map";
import {
  HALL_CARD_COOKIE, HALL_COLUMNS_COOKIE, HALL_DONE_COOKIE, hallHallsCookieName, parseHallCardVariant, parseHallColumns, parseHallIds, parseHallShowDone,
} from "@/lib/hall/view-prefs";
import { loadHallDay, searchGuests } from "./actions";
import { HallClient } from "./_components/hall-client";
import { CrmNoAccess } from "../_components/crm-no-access";

export const metadata: Metadata = { title: "Резервы" };

export default async function HallPage({
  searchParams,
}: {
  /** `reservation` — открыть этот резерв (ссылка с главной станции); читает экран. */
  searchParams: Promise<{ date?: string; create?: string; guest?: string; reservation?: string }>;
}) {
  if (!(await getCachedUser())) redirect("/login");
  const [can, venueId, query] = await Promise.all([
    getCachedPermissionChecker(),
    getCachedActiveVenueId(),
    searchParams,
  ]);
  if (!can("crm.view_reservations")) return <CrmNoAccess title="Нет доступа к залу" can={can} />;
  if (!venueId)
    return (
      <PageFrame>
        <EmptyState icon={Store} title="Выберите заведение" description="Зал показывается для одного заведения" />
      </PageFrame>
    );
  // Без даты в адресе — рабочий день заведения сейчас (бронь на 01:00 — ещё вечер).
  const explicit = query.date && validDate(query.date) ? query.date : null;
  const [date, overviewOpen, store] = await Promise.all([
    explicit ?? venueBusinessDateNow(venueId),
    readOverviewOpen(OVERVIEW_KEYS.hall),
    cookies(),
  ]);
  const day = unwrapAction(await loadHallDay(date));
  // Бронь для гостя по ссылке (`?create=reservation&guest=<id>`): гостя ищем здесь,
  // а не из панели — серверное действие на открытии оборвала бы чистка адреса.
  let bookingGuest: GuestHit | "missing" | undefined;
  if (query.create === "reservation" && query.guest) {
    const found = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(query.guest)
      ? await searchGuests(query.guest)
      : null;
    bookingGuest = (found?.ok ? found.data.find((g) => g.id === query.guest!.toLowerCase()) : undefined) ?? "missing";
  }
  // На станции права из набора есть у каждого с доступом к ней, а удаление смотрит ещё и на
  // должность — это знает только база (497). Ошибка или старая база — пункта нет.
  const canDelete = can("crm.delete_reservations")
    ? (await asLooseDb(await createClient()).rpc("crm_can_delete_reservations", { p_venue: venueId })).data === true
    : false;
  return (
    <HallClient
      key={venueId}
      initial={day}
      venueId={venueId}
      initialOverviewOpen={overviewOpen}
      initialHallIds={parseHallIds(store.get(hallHallsCookieName(venueId))?.value)}
      initialColumns={parseHallColumns(store.get(HALL_COLUMNS_COOKIE)?.value)}
      initialCardVariant={parseHallCardVariant(store.get(HALL_CARD_COOKIE)?.value)}
      initialShowDone={parseHallShowDone(store.get(HALL_DONE_COOKIE)?.value)}
      canEditTables={Boolean(can("org.manage_venues"))}
      canViewGuests={Boolean(can("crm.view_guests"))}
      canDelete={canDelete}
      bookingGuest={bookingGuest}
    />
  );
}
