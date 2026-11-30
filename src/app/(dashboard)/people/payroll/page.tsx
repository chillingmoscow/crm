import { readOverviewOpen } from "@/lib/ui/overview-pref-server";
import { OVERVIEW_KEYS } from "@/lib/ui/overview-pref";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { loadAttendanceAttention, loadPayrollOverview } from "@/app/(dashboard)/people/payroll/actions";
import { attentionKey, type AttentionSnapshot } from "@/lib/payroll/attention-snapshot";
import { getCachedPermissions } from "@/lib/supabase/server";
import { unwrapAction } from "@/lib/actions/result";
import { validDate } from "@/lib/sales/time";
import { PayrollWorkspace } from "@/app/(dashboard)/people/payroll/_components/payroll-workspace";
import { Lock } from "lucide-react";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { PageFrame } from "@/components/shared/page-frame";
import { EmptyState } from "@/components/ui/empty-state";

export const metadata: Metadata = { title: "Зарплата" };

export default async function PayrollPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; tab?: string; create?: string }>;
}) {
  const query = await searchParams;
  const month =
    query.month &&
    /^\d{4}-\d{2}$/.test(query.month) &&
    validDate(`${query.month}-01`)
      ? query.month
      : new Date()
          .toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" })
          .slice(0, 7);
  if (query.tab === "attendance") redirect(`/schedule?date=${month}-01`);
  // Без своей зарплаты и зарплаты команды страница пустая — данных не грузим.
  const permissions = await getCachedPermissions();
  if (!permissions.includes("payroll.view") && !permissions.includes("payroll.view_own"))
    return (
      <PageFrame>
        <Breadcrumbs items={[{ label: "Люди" }, { label: "Зарплата" }]} />
        <EmptyState
          icon={Lock}
          title="Нет доступа к зарплате"
          description="Попросите владельца аккаунта открыть доступ к разделу"
        />
      </PageFrame>
    );
  // Название заведения (для шапки выгрузки ведомости) приходит в том же
  // запросе к venues, что и часовой пояс, — без отдельного шага после обзора.
  // «Ждут проверки» — в той же волне: уведомление над вкладками есть в первой
  // разметке и не сдвигает страницу, появляясь после загрузки скриптов.
  const [data, overviewOpen, attention] = await Promise.all([
    loadPayrollOverview(month).then(unwrapAction),
    readOverviewOpen(OVERVIEW_KEYS.payroll),
    // Уведомление видно только с правом просмотра зарплаты — без него не считаем.
    permissions.includes("payroll.view")
      ? loadAttendanceAttention([month])
          .then(unwrapAction)
          .then((items): AttentionSnapshot => ({ key: attentionKey([month]), items, at: Date.now() }))
          .catch(() => undefined)
      : undefined,
  ]);
  return (
    <PayrollWorkspace
      key={`${data.venueId}:${month}`}
      data={data}
      initialMonth={month}
      venueName={data.venueName ?? null}
      initialOverviewOpen={overviewOpen}
      initialAttention={attention}
      openCreate={query.create === "payment" || query.create === "entry" ? query.create : undefined}
    />
  );
}
