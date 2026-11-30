import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Lock } from "lucide-react";
import { PageFrame } from "@/components/shared/page-frame";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { EmptyState } from "@/components/ui/empty-state";
import { getCachedPermissionChecker, getCachedUser } from "@/lib/supabase/server";
import { CrmNoAccess } from "../../_components/crm-no-access";
import { loadGuestPhoneMatches } from "../actions";
import { PhoneMatchesClient } from "./phone-matches-client";

export const metadata: Metadata = { title: "Совпадения телефона" };

const crumbs = [{ label: "CRM" }, { label: "Гости", href: "/crm/guests" }, { label: "Совпадения телефона" }];

/**
 * /crm/guests/duplicates — «Совпадения телефона»: пары карточек, где у второй тот же
 * номер, что уже записан у первой. Пары считаются на лету (миграция 463), поэтому экран
 * сам подхватывает совпадения после синхронизации Quick Resto. Только владельцу.
 */
export default async function GuestPhoneMatchesPage() {
  const [user, can] = await Promise.all([getCachedUser(), getCachedPermissionChecker()]);
  if (!user) redirect("/login");
  // Без права на гостей — как соседние страницы гостей (в том числе «только с рабочей станции»).
  if (!can("crm.view_guests")) return <CrmNoAccess title="Нет доступа к гостям" can={can} />;
  // Владельца проверяет само действие (один запрос): не владельцу пары не читаются.
  const data = await loadGuestPhoneMatches();
  if (data.ok && !data.data.canReview)
    return (
      <>
        <Breadcrumbs items={crumbs} />
        <PageFrame>
          <EmptyState
            icon={Lock}
            title="Совпадения телефона доступны владельцу"
            description="Пары гостей с одним телефоном разбирает владелец аккаунта"
          />
        </PageFrame>
      </>
    );
  return <PhoneMatchesClient initial={data.ok ? data.data : null} initialError={data.ok ? null : data.error} />;
}
