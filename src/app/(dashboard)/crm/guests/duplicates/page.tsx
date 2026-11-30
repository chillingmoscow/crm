import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Lock } from "lucide-react";
import { PageFrame } from "@/components/shared/page-frame";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { EmptyState } from "@/components/ui/empty-state";
import { getCachedPermissionChecker, getCachedUser } from "@/lib/supabase/server";
import { CrmNoAccess } from "../../_components/crm-no-access";
import { loadGuestDuplicates } from "../actions";
import { DuplicatesClient } from "./duplicates-client";

export const metadata: Metadata = { title: "Разбор дублей" };

const crumbs = [{ label: "CRM" }, { label: "Гости", href: "/crm/guests" }, { label: "Разбор дублей" }];

/**
 * /crm/guests/duplicates — пары карточек гостей, похожих на одного человека
 * (перенос из Notion, совпавший телефон). Временный экран для владельца: разобрать
 * дубли после переноса базы.
 */
export default async function GuestDuplicatesPage() {
  const [user, can] = await Promise.all([getCachedUser(), getCachedPermissionChecker()]);
  if (!user) redirect("/login");
  const notOwner = (
    <>
      <Breadcrumbs items={crumbs} />
      <PageFrame>
        <EmptyState
          icon={Lock}
          title="Разбор дублей доступен владельцу"
          description="Пары похожих гостей разбирает владелец аккаунта"
        />
      </PageFrame>
    </>
  );
  // Без права на гостей — как соседние страницы гостей (в том числе «только с рабочей станции»).
  if (!can("crm.view_guests")) return <CrmNoAccess title="Нет доступа к гостям" can={can} />;
  // Владельца проверяет само действие (один запрос): не владельцу пары не читаются.
  const data = await loadGuestDuplicates();
  if (data.ok && !data.data.canReview) return notOwner;
  return <DuplicatesClient initial={data.ok ? data.data : null} initialError={data.ok ? null : data.error} />;
}
