import type { Metadata } from "next";
import { readAdeskPage } from "@/lib/integrations/adesk/data";
import { integrationPageScope } from "@/lib/integrations/settings";
import { IntegrationLayout, IntegrationNotice, IntegrationSection } from "../_components/integration-layout";
import { AdeskScreen } from "./adesk-screen";

export const metadata: Metadata = { title: "Adesk" };

export default async function AdeskPage() {
  const [scope, data] = await Promise.all([integrationPageScope(), readAdeskPage()]);
  // Объяснение, а не перенаправление: над страницей есть loading.tsx (CLAUDE.md).
  if (!data)
    return <IntegrationLayout provider="adesk" title="Adesk"><IntegrationSection title="Копия данных"><IntegrationNotice>Копия Adesk не включена или доступна только владельцу организации</IntegrationNotice></IntegrationSection></IntegrationLayout>;
  return <AdeskScreen key={scope.accountId} initial={data} />;
}
