import type { Metadata } from "next";
import { readMapping } from "@/lib/integrations/adesk/links";
import { integrationPageScope } from "@/lib/integrations/settings";
import { IntegrationLayout, IntegrationNotice, IntegrationSection } from "../../_components/integration-layout";
import { MappingScreen } from "./mapping-screen";

export const metadata: Metadata = { title: "Соответствие с Adesk" };

export default async function AdeskMappingPage() {
  const [scope, data] = await Promise.all([integrationPageScope(), readMapping()]);
  // Объяснение, а не перенаправление: над страницей есть loading.tsx (CLAUDE.md).
  if (!data)
    return <IntegrationLayout provider="adesk" title="Соответствие с Adesk"><IntegrationSection title="Справочники"><IntegrationNotice>Копия Adesk не включена или доступна только владельцу организации</IntegrationNotice></IntegrationSection></IntegrationLayout>;
  return <MappingScreen key={scope.accountId} initial={data} />;
}
