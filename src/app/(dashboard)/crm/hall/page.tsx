import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Lock, Store } from "lucide-react";
import { PageFrame } from "@/components/shared/page-frame";
import { EmptyState } from "@/components/ui/empty-state";
import { unwrapAction } from "@/lib/actions/result";
import { venueBusinessDateNow } from "@/lib/hall/venue-clock";
import { validDate } from "@/lib/sales/time";
import {
  getCachedActiveVenueId,
  getCachedPermissionChecker,
  getCachedUser,
} from "@/lib/supabase/server";
import { readOverviewOpen } from "@/lib/ui/overview-pref-server";
import { OVERVIEW_KEYS } from "@/lib/ui/overview-pref";
import { loadHallDay } from "./actions";
import { HallClient } from "./_components/hall-client";

export const metadata: Metadata = { title: "Зал" };

export default async function HallPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string }>;
}) {
  if (!(await getCachedUser())) redirect("/login");
  const [can, venueId, query] = await Promise.all([
    getCachedPermissionChecker(),
    getCachedActiveVenueId(),
    searchParams,
  ]);
  if (!can("crm.view_reservations"))
    return (
      <PageFrame>
        <EmptyState
          icon={Lock}
          title="Нет доступа к залу"
          description="Попросите владельца аккаунта выдать доступ"
        />
      </PageFrame>
    );
  if (!venueId)
    return (
      <PageFrame>
        <EmptyState icon={Store} title="Выберите заведение" description="Зал показывается для одного заведения" />
      </PageFrame>
    );
  // Без даты в адресе — рабочий день заведения сейчас (бронь на 01:00 — ещё вечер).
  const explicit = query.date && validDate(query.date) ? query.date : null;
  const [date, overviewOpen] = await Promise.all([
    explicit ?? venueBusinessDateNow(venueId),
    readOverviewOpen(OVERVIEW_KEYS.hall),
  ]);
  const day = unwrapAction(await loadHallDay(date));
  return (
    <HallClient
      key={venueId}
      initial={day}
      venueId={venueId}
      initialOverviewOpen={overviewOpen}
      canEditTables={Boolean(can("org.manage_venues"))}
    />
  );
}
