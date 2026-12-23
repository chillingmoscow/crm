import { Lock } from "lucide-react";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { PageFrame } from "@/components/shared/page-frame";
import { EmptyState } from "@/components/ui/empty-state";

/** Ни своей зарплаты, ни зарплаты команды: показывать нечего, данных не грузим. */
export function PayrollNoAccess() {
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
}
