import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Lock } from "lucide-react";
import { PageFrame } from "@/components/shared/page-frame";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { EmptyState } from "@/components/ui/empty-state";
import {
  createClient,
  getCachedActiveAccountId,
  getCachedPermissionChecker,
  getCachedUser,
} from "@/lib/supabase/server";
import { asLooseDb } from "@/lib/supabase/loose";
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
  const [user, can, account] = await Promise.all([
    getCachedUser(),
    getCachedPermissionChecker(),
    getCachedActiveAccountId(),
  ]);
  if (!user) redirect("/login");
  const owner =
    !!account &&
    (await asLooseDb(await createClient()).rpc("is_account_owner", { p_account_id: account })).data === true;
  if (!can("crm.view_guests") || !owner)
    return (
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
  const data = await loadGuestDuplicates();
  return <DuplicatesClient initial={data.ok ? data.data : null} initialError={data.ok ? null : data.error} />;
}
