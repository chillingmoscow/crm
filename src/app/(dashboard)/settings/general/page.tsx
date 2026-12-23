import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { PageFrame } from "@/components/shared/page-frame";
import { TablePageHeader } from "@/components/shared/table/table-page-header";
import { normalizeAmountRoundingScale } from "@/lib/format/amount";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  getCachedActiveAccountId,
  getCachedPermissionChecker,
  getCachedUser,
} from "@/lib/supabase/server";
import { GeneralSettings } from "./_components/general-settings";

export const metadata: Metadata = { title: "Общие настройки" };

type AccountSettingsRow = {
  amount_rounding_scale: number | null;
  inventory_ai_suggestions_enabled: boolean | null;
  timezone: string | null;
};

export default async function GeneralSettingsPage() {
  const [user, accountId, can] = await Promise.all([
    getCachedUser(),
    getCachedActiveAccountId(),
    getCachedPermissionChecker(),
  ]);
  const allowed = can("settings.manage_integrations");

  if (!user) redirect("/login");
  if (!accountId || !allowed) redirect("/dashboard");

  const admin = createAdminClient();
  const { data: account } = await admin
    .from("accounts")
    .select("amount_rounding_scale, inventory_ai_suggestions_enabled, timezone")
    .eq("id", accountId)
    .maybeSingle<AccountSettingsRow>();

  const amountRoundingScale = normalizeAmountRoundingScale(account?.amount_rounding_scale);
  const timezone = account?.timezone?.trim() || "Europe/Moscow";

  return (
    <PageFrame className="flex flex-col gap-6">
      <Breadcrumbs items={[{ label: "Настройки" }, { label: "Общие" }]} />
      <TablePageHeader title="Общие настройки" />

      <GeneralSettings
        values={{
          amountRoundingScale,
          timezone,
          aiSuggestions: Boolean(account?.inventory_ai_suggestions_enabled),
        }}
      />
    </PageFrame>
  );
}
