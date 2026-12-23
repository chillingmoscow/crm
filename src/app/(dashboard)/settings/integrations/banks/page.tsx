import type { Metadata } from "next";
import { unwrapAction } from "@/lib/actions/result";
import { readBanksIfOwner } from "@/lib/integrations/banks/data";
import { integrationPageScope } from "@/lib/integrations/settings";
import { IntegrationLayout, IntegrationNotice, IntegrationSection } from "../_components/integration-layout";
import { readBankPage } from "./actions";
import { BankSettings } from "./bank-settings";

export const metadata: Metadata = { title: "Банки" };

export default async function BanksPage() {
  const scope = await integrationPageScope();
  // Не владельцу — объяснение, а не перенаправление: над страницей есть loading.tsx (CLAUDE.md).
  if (!(await readBanksIfOwner()))
    return <IntegrationLayout provider="banks" title="Банки"><IntegrationSection title="Подключения"><IntegrationNotice>Банковские выписки доступны владельцу организации</IntegrationNotice></IntegrationSection></IntegrationLayout>;
  return <BankSettings key={scope.accountId} initial={unwrapAction(await readBankPage())} />;
}
