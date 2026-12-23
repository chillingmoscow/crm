import type { Metadata } from "next";
import { readBanksIfOwner } from "@/lib/integrations/banks/data";
import { moscowDay } from "@/lib/integrations/banks/normalize";
import { integrationPageScope } from "@/lib/integrations/settings";
import { unwrapAction } from "@/lib/actions/result";
import { IntegrationLayout, IntegrationNotice, IntegrationSection } from "../../_components/integration-layout";
import { readBankPage } from "../actions";
import { BankDays } from "./bank-days";

export const metadata: Metadata = { title: "Сверка выписки" };

export default async function BankDaysPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }] = await Promise.all([params, integrationPageScope()]);
  const data = (await readBanksIfOwner()) ? unwrapAction(await readBankPage()) : null;
  const connection = data?.connections.find(c => c.id === id);
  if (!data || !connection)
    return <IntegrationLayout provider="banks" title="Банки"><IntegrationSection title="Сверка по дням"><IntegrationNotice>{data ? "Подключение не найдено" : "Банковские выписки доступны владельцу организации"}</IntegrationNotice></IntegrationSection></IntegrationLayout>;
  return <BankDays key={id} connection={connection} account={data.accounts.find(a => a.id === connection.bank_account_id) ?? null} today={moscowDay()} />;
}
