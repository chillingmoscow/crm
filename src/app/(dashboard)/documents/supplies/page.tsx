import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Lock } from "lucide-react";
import {
  getCachedUser,
  getCachedPermissionChecker,
} from "@/lib/supabase/server";
import { getActiveAccountAmountRoundingScale } from "@/lib/settings/account";
import { PageFrame } from "@/components/shared/page-frame";
import { EmptyState } from "@/components/ui/empty-state";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { getHomeContext } from "@/lib/home/context";
import { ACT_PERMISSIONS, ACT_SECTION } from "@/lib/stock/acts/form";
import { zonedMonth } from "@/lib/stock/acts/pending";
import { loadMyStockActs, loadPendingStockActs } from "../writeoffs/acts-actions";
import { MySuppliesSection } from "./_components/my-supplies";
import { loadSupplyFormOptions } from "./supply-actions";
import { loadSupplies } from "./actions";
import { SuppliesClient } from "./supplies-client";
import type { SupplyFilters, SupplyRights } from "@/lib/supplies/types";
import { supplyCalendarDate } from "@/lib/supplies/source";

export const metadata: Metadata = { title: "Приходные накладные" };

export default async function SuppliesPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  if (!(await getCachedUser())) redirect("/login");
  const can = await getCachedPermissionChecker();
  const rights: SupplyRights = {
    finance: can("finance.view_transactions"),
    canCreate: can(ACT_PERMISSIONS.supply.create),
    canPost: can(ACT_PERMISSIONS.supply.post),
  };
  const full = rights.finance || rights.canPost;
  const ctx = full || rights.canCreate ? await getHomeContext() : null;
  if (!ctx)
    return (
      <PageFrame>
        <Breadcrumbs items={[{ label: "Документы" }, { label: ACT_SECTION.supply.title }]} />
        <EmptyState icon={Lock} title={ACT_SECTION.supply.noAccess} description="Обратитесь к управляющему." />
      </PageFrame>
    );
  // Сбой настроек формы страницу не роняет: они загрузятся при открытии формы.
  const options = rights.canCreate || rights.canPost ? loadSupplyFormOptions(ctx.venueId) : null;
  // Кто только вносит, видит свои накладные: закупочные цены команды ему не показываем.
  if (!full) {
    const [mine, form] = await Promise.all([loadMyStockActs(ctx.venueId, "supply"), options]);
    return (
      <MySuppliesSection
        key={ctx.venueId}
        venueId={ctx.venueId}
        timezone={ctx.timezone}
        initial={mine}
        formOptions={form?.ok ? form.data : undefined}
      />
    );
  }
  const pendingView = rights.canPost && (await searchParams).view === "pending";
  let filters: SupplyFilters = {
    month: new Date().toISOString().slice(0, 7),
    view: "",
    search: "",
    paid: "",
    provider: null,
    store: null,
    missing: false,
    page: 0,
    size: 25,
    sort: "date",
    desc: true,
  };
  const [first, amountRoundingScale, pending, form] = await Promise.all([
    loadSupplies(filters),
    getActiveAccountAmountRoundingScale(),
    rights.canPost ? loadPendingStockActs(ctx.venueId, "supply") : null,
    options,
  ]);
  let data = first;
  // Открываем текущий месяц заведения, а если в нём накладных нет — последний
  // месяц с накладными до него.
  const current = supplyCalendarDate(
    new Date().toISOString(),
    data.timezone,
  ).slice(0, 7);
  const selected = data.months.includes(current)
    ? current
    : (data.months.filter((m) => m <= current).at(-1) ?? current);
  // Кнопка «Провести» на главной: открываем месяц самой старой непроведённой.
  const oldest = pendingView && pending?.ok ? pending.data.oldestAt : null;
  const month = oldest ? zonedMonth(oldest, data.timezone).slice(0, 7) : selected;
  if (month !== filters.month || pendingView) {
    filters = { ...filters, month, view: pendingView ? "pending" : "" };
    data = await loadSupplies(filters, data.venueId);
  }
  return (
    <SuppliesClient
      key={data.venueId}
      initial={data}
      initialFilters={filters}
      amountRoundingScale={amountRoundingScale}
      rights={rights}
      pending={pending?.ok ? pending.data : null}
      formOptions={form?.ok ? form.data : undefined}
    />
  );
}
