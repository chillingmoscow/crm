import { redirect } from "next/navigation";
import { Lock } from "lucide-react";

import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { PageFrame } from "@/components/shared/page-frame";
import { EmptyState } from "@/components/ui/empty-state";
import { getHomeContext } from "@/lib/home/context";
import { ACT_SECTION, type ActKind } from "@/lib/stock/acts/form";
import { getCachedPermissionChecker, getCachedUser } from "@/lib/supabase/server";
import {
  loadActFormOptions,
  loadMyStockActs,
  loadPendingStockActs,
  loadStockActsMonth,
} from "../writeoffs/acts-actions";
import { MyActsSection, StockActsSection } from "./stock-acts-section";

/**
 * Раздел актов одного вида: «Акты приготовлений» целиком и «Акты списаний» у того, кому журнал
 * Quick Resto не открыт (сотрудник на телефоне и на станции). Кто оформляет, видит свои акты;
 * кто проводит — все акты месяца и быстрые фильтры.
 */
export async function StockActsPage({ kind }: { kind: ActKind }) {
  if (!(await getCachedUser())) redirect("/login");
  const section = ACT_SECTION[kind];
  const can = await getCachedPermissionChecker();
  const canCreate = can("stock.create_acts");
  const canPost = can("stock.post_acts");
  const ctx = canCreate || canPost ? await getHomeContext() : null;
  if (!ctx)
    return (
      <PageFrame>
        <Breadcrumbs items={[{ label: "Документы" }, { label: section.title }]} />
        <EmptyState icon={Lock} title={section.noAccess} description="Обратитесь к управляющему." />
      </PageFrame>
    );
  // Список, причины и склад — сервером, одной волной: страница открывается готовой. Сбой —
  // клиент покажет ошибку с повтором (список) или загрузит настройки при открытии формы.
  const currentMonth = `${ctx.calendarDay.slice(0, 7)}-01`;
  const [mine, month, pending, options] = await Promise.all([
    canPost ? null : loadMyStockActs(ctx.venueId, kind),
    canPost ? loadStockActsMonth(ctx.venueId, kind, currentMonth.slice(0, 7)) : null,
    canPost ? loadPendingStockActs(ctx.venueId, kind) : null,
    loadActFormOptions(ctx.venueId),
  ]);
  const setup = options.ok
    ? { reasons: options.data.reasons, storeConfigured: options.data.storeConfigured, fromPhone: options.data.fromPhone, timezone: options.data.timezone }
    : undefined;
  const key = `${ctx.venueId}:${kind}`;
  if (mine) return <MyActsSection key={key} kind={kind} venueId={ctx.venueId} timezone={ctx.timezone} initial={mine} setup={setup} />;
  return (
    <StockActsSection
      key={key}
      kind={kind}
      venueId={ctx.venueId}
      timezone={ctx.timezone}
      currentMonth={currentMonth}
      canCreate={canCreate}
      initialActs={month ? { month: currentMonth, result: month } : null}
      initialPending={pending?.ok ? pending.data : null}
      setup={setup}
    />
  );
}
