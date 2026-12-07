import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Lock } from "lucide-react";
import { PageFrame } from "@/components/shared/page-frame";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { EmptyState } from "@/components/ui/empty-state";
import { getCachedPermissionChecker, getCachedUser } from "@/lib/supabase/server";
import { winBackTab } from "@/lib/guests/win-back";
import { CrmNoAccess } from "../../_components/crm-no-access";
import { loadWinBack } from "../actions";
import { WinBackClient } from "./return-client";

export const metadata: Metadata = { title: "Кого вернуть" };

const crumbs = [{ label: "CRM" }, { label: "Гости", href: "/crm/guests" }, { label: "Кого вернуть" }];

/**
 * /crm/guests/return — «Кого вернуть»: гости, которые остывают, не вернулись, ходят реже
 * или пропали (миграция 500). Вкладка из адреса (`?tab=`) — только при открытии: дальше
 * экран держит её в состоянии и адрес не пишет (CLAUDE.md, «Запись адреса…»).
 */
export default async function GuestWinBackPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const [user, can] = await Promise.all([getCachedUser(), getCachedPermissionChecker()]);
  if (!user) redirect("/login");
  if (!can("crm.view_guests")) return <CrmNoAccess title="Нет доступа к гостям" can={can} />;
  if (!can("crm.view_guest_details"))
    return (
      <>
        <Breadcrumbs items={crumbs} />
        <PageFrame>
          <EmptyState
            icon={Lock}
            title="Список скрыт"
            description="«Кого вернуть» виден с правом просмотра подробностей гостей"
          />
        </PageFrame>
      </>
    );
  const tab = winBackTab((await searchParams).tab);
  const data = await loadWinBack({ tab, page: 0, size: 50 });
  return (
    <WinBackClient
      key={data.ok ? data.data.venueId : "error"}
      initialTab={tab}
      initial={data.ok ? data.data : null}
      initialError={data.ok ? null : data.error}
    />
  );
}
