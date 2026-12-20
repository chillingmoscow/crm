import type { Metadata } from "next";
import { integrationPageScope, integrationVenues } from "@/lib/integrations/settings";
import { unwrapAction } from "@/lib/actions/result";
import { readBotConnection } from "./actions";
import { BotSettings } from "./bot-settings";

export const metadata: Metadata = { title: "Telegram-бот гостей" };

export default async function BotIntegrationPage() {
  const [scope, venueOptions] = await Promise.all([integrationPageScope(), integrationVenues()]);
  // Подключение читает и меняет только владелец: адрес бота остальным не отдаём.
  const connection = scope.owner ? unwrapAction(await readBotConnection()) : null;
  return <BotSettings key={scope.accountId} initial={connection} owner={scope.owner} {...venueOptions} />;
}
