import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { UserX } from "lucide-react";
import { ProfilePageFrame } from "@/components/shared/page-frame";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import {
  getCachedActiveVenueId,
  getCachedPermissionChecker,
  getCachedUser,
} from "@/lib/supabase/server";
import { loadGuest, loadGuestBotProfile, loadGuestPortrait, loadGuestVisits } from "../actions";
import { GuestPage, type GuestTab } from "./_components/guest-page";
import { CrmNoAccess } from "../../_components/crm-no-access";

export const metadata: Metadata = { title: "Гость" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TABS: GuestTab[] = ["main", "about", "preferences", "visits", "history", "danger"];

export default async function GuestServerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const [{ id }, { tab }] = await Promise.all([params, searchParams]);
  if (!UUID.test(id)) redirect("/crm/guests");
  const [user, can, venueId] = await Promise.all([
    getCachedUser(),
    getCachedPermissionChecker(),
    getCachedActiveVenueId(),
  ]);
  if (!user) redirect("/login");
  if (!can("crm.view_guests")) return <CrmNoAccess title="Нет доступа к гостям" can={can} />;
  if (!venueId) redirect("/crm/guests");
  const guestId = id.toLowerCase();
  // Карточка, визиты, портрет и предпочтения из бота — параллельно: они не держат шапку, но и
  // не догружаются отдельным запросом из браузера после открытия. Сбой визитов, портрета или
  // бота — только их блок.
  const [found, visits, portrait, bot] = await Promise.all([
    loadGuest(venueId, guestId),
    loadGuestVisits(venueId, guestId),
    loadGuestPortrait(venueId, guestId),
    loadGuestBotProfile(venueId, guestId),
  ]);
  if (!found.ok)
    return (
      <>
        <Breadcrumbs items={[{ label: "CRM" }, { label: "Гости", href: "/crm/guests" }, { label: "Гость" }]} />
        <ProfilePageFrame>
          <EmptyState
            icon={UserX}
            title="Гость не найден"
            description={found.error}
            action={
              <Button variant="outline" asChild>
                <Link href="/crm/guests">К списку гостей</Link>
              </Button>
            }
          />
        </ProfilePageFrame>
      </>
    );
  const initialTab = TABS.includes(tab as GuestTab) ? (tab as GuestTab) : "main";
  return (
    <GuestPage
      key={found.data.id}
      initial={found.data}
      venueId={venueId}
      visits={visits.ok ? visits.data : null}
      visitsError={visits.ok ? null : visits.error}
      portrait={portrait.ok ? portrait.data : null}
      portraitError={portrait.ok ? null : portrait.error}
      bot={bot.ok ? bot.data : null}
      botError={bot.ok ? null : bot.error}
      canBook={Boolean(can("crm.manage_reservations"))}
      initialTab={initialTab}
    />
  );
}
