import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Lock } from "lucide-react";

import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { PageFrame } from "@/components/shared/page-frame";
import { EmptyState } from "@/components/ui/empty-state";
import { getCachedActiveVenueId, getCachedPermissionChecker, getCachedUser } from "@/lib/supabase/server";
import { loadActFormOptions, loadMyStockActs } from "../../documents/writeoffs/acts-actions";
import { StockActsClient } from "./stock-acts-client";

export const metadata: Metadata = { title: "Списания и приготовления" };

/**
 * Списания сотрудника: «Мои акты» и форма оформления. Один адрес для телефона (кнопка
 * «Списать» на главной) и станции (пункт «Списания» в меню): журнал «Документы → Списания»
 * требует права видеть итоги инвентаризации, которого у сотрудника нет.
 */
export default async function StockActsPage({ searchParams }: { searchParams: Promise<{ new?: string }> }) {
  if (!(await getCachedUser())) redirect("/login");
  const can = await getCachedPermissionChecker();
  const venueId = await getCachedActiveVenueId();
  if (!venueId || !can("stock.create_acts"))
    return (
      <PageFrame>
        <Breadcrumbs items={[{ label: "Списания" }]} />
        <EmptyState icon={Lock} title="Нет доступа к списаниям" description="Обратитесь к управляющему." />
      </PageFrame>
    );
  // Список, причины и склад — сервером, одной волной: страница открывается готовой. Сбой —
  // клиент покажет ошибку с повтором (список) или загрузит настройки при открытии формы.
  const [acts, options, params] = await Promise.all([
    loadMyStockActs(venueId),
    loadActFormOptions(venueId),
    searchParams,
  ]);
  return (
    <StockActsClient
      key={venueId}
      venueId={venueId}
      initialActs={acts.ok ? acts.data : null}
      initialError={acts.ok ? null : acts.error}
      setup={options.ok ? { reasons: options.data.reasons, storeConfigured: options.data.storeConfigured } : undefined}
      openOnLoad={params.new === "1"}
    />
  );
}
