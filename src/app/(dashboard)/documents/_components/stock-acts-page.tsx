import { redirect } from "next/navigation";
import { Lock } from "lucide-react";

import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { PageFrame } from "@/components/shared/page-frame";
import { EmptyState } from "@/components/ui/empty-state";
import { getHomeContext } from "@/lib/home/context";
import { ACT_SECTION, type ActKind } from "@/lib/stock/acts/form";
import { getCachedPermissionChecker, getCachedUser } from "@/lib/supabase/server";
import { loadActFormOptions, loadMyStockActs, loadStockActsQueue } from "../writeoffs/acts-actions";
import { StockActsSection } from "./stock-acts-section";

/**
 * Раздел актов одного вида: «Акты приготовлений» целиком и «Акты списаний» у того, кому журнал
 * Quick Resto не открыт (сотрудник на телефоне и на станции). Своё видит тот, кто оформляет,
 * очередь и проведённые — тот, кто проводит.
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
  // Списки, причины и склад — сервером, одной волной: страница открывается готовой. Сбой —
  // клиент покажет ошибку с повтором (список) или загрузит настройки при открытии формы.
  const [mine, queue, options] = await Promise.all([
    canCreate ? loadMyStockActs(ctx.venueId, kind) : null,
    canPost ? loadStockActsQueue(ctx.venueId, kind) : null,
    loadActFormOptions(ctx.venueId),
  ]);
  return (
    <StockActsSection
      key={`${ctx.venueId}:${kind}`}
      kind={kind}
      venueId={ctx.venueId}
      timezone={ctx.timezone}
      currentMonth={`${ctx.calendarDay.slice(0, 7)}-01`}
      canCreate={canCreate}
      canPost={canPost}
      initialMine={mine}
      initialQueue={queue}
      setup={options.ok ? { reasons: options.data.reasons, storeConfigured: options.data.storeConfigured } : undefined}
    />
  );
}
