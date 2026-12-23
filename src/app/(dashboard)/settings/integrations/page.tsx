import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { checked, integrationPageScope } from "@/lib/integrations/settings";
import { LocalDateTime } from "@/components/shared/local-date-time";
import { readAdeskIfOwner } from "@/lib/integrations/adesk/data";
import { readBanksIfOwner } from "@/lib/integrations/banks/data";
import { countRu, pluralRu } from "@/lib/format/plural";
import { botStatus, botSyncErrorText } from "@/lib/guests/bot-connection";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { PageFrame } from "@/components/shared/page-frame";
import { TablePageHeader } from "@/components/shared/table/table-page-header";
import { IntegrationStatus, IntegrationWarning, type IntegrationTone } from "./_components/integration-layout";
import { IntegrationLogo, type IntegrationProvider } from "./_components/integration-logo";

export const metadata: Metadata = { title: "Интеграции" };

type Card = { title: string; provider: IntegrationProvider; href: string; description: string; status: string; tone: IntegrationTone; detail: ReactNode };

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<{ quickresto?: string }> }) {
  const [s, params] = await Promise.all([integrationPageScope(), searchParams]);
  const [tilda, telegram, quickresto, venues, pools, undelivered, guestBot, banks, adesk] = await Promise.all([
    s.db.from<{ enabled: boolean; last_received_at: string | null }>("candidate_connections").select("enabled,last_received_at").eq("account_id", s.accountId).maybeSingle(),
    s.db.from<{ bot_username: string | null }>("organization_telegram_settings").select("bot_username").eq("account_id", s.accountId).maybeSingle(),
    s.db.from<{ login: string | null; status: string | null; last_tested_at: string | null }>("integration_connections").select("login,status,last_tested_at").eq("account_id", s.accountId).eq("provider", "quickresto").maybeSingle(),
    s.db.from<{ id: string }[]>("venues").select("id").eq("account_id", s.accountId).is("archived_at", null),
    s.db.from<{ venue_id: string; office_pool_initialized: boolean }[]>("candidate_employment_settings").select("venue_id,office_pool_initialized").eq("account_id", s.accountId),
    s.db.from("candidate_jobs").select("id", { count: "exact", head: true }).eq("account_id", s.accountId).eq("state", "error").in("kind", ["notify", "hired", "chat_invites"]),
    s.db.from<{ enabled: boolean; last_ok_at: string | null; last_error: string | null }>("crm_bot_connections").select("enabled,last_ok_at,last_error").eq("account_id", s.accountId).maybeSingle(),
    readBanksIfOwner(),
    readAdeskIfOwner(),
  ]);
  const t = checked(tilda), tg = checked(telegram), qr = checked(quickresto), venueRows = checked(venues) ?? [], poolRows = checked(pools) ?? [];
  checked(undelivered);
  const failed = undelivered.count ?? 0;
  const ready = venueRows.filter(v => poolRows.some(p => p.venue_id === v.id && p.office_pool_initialized)).length;
  const bot = checked(guestBot), botError = bot?.enabled ? botSyncErrorText(bot.last_error) : null;
  const botState = botStatus(bot && { enabled: bot.enabled, lastOkAt: bot.last_ok_at, lastError: botError });
  const qrReady = !!qr?.last_tested_at && qr.status !== "disabled";

  const hiring: Card[] = [
    { title: "Tilda", provider: "tilda", href: "/settings/integrations/tilda", description: "Анкеты с сайта попадают в кандидатов",
      status: !t ? "Не настроено" : t.enabled ? "Работает" : "Выключено", tone: t?.enabled ? "success" : "neutral",
      detail: t?.last_received_at ? <>Последняя анкета <LocalDateTime value={t.last_received_at} variant="dayTime" /></> : t ? "Анкет пока не было" : "Подключите форму сайта" },
    { title: "Telegram", provider: "telegram", href: "/settings/integrations/telegram", description: "Уведомления, чаты сотрудников, задачи и график",
      status: !tg ? "Не настроено" : failed ? "Требует внимания" : "Работает", tone: !tg ? "neutral" : failed ? "warning" : "success",
      detail: failed ? `Не доставлено сообщений: ${failed}` : tg?.bot_username ? `@${tg.bot_username}` : tg ? "Бот подключён" : "Подключите бота организации" },
    { title: "Коды замка", provider: "office-codes", href: "/settings/integrations/office-codes", description: "Коды доступа для новых сотрудников",
      status: ready && ready === venueRows.length ? "Работает" : ready ? "Частично" : "Не настроено", tone: ready && ready === venueRows.length ? "success" : ready ? "warning" : "neutral",
      detail: venueRows.length ? `Настроено заведений: ${ready} из ${venueRows.length}` : "Нет заведений" },
  ];
  const pos: Card[] = [
    { title: "Quick Resto", provider: "quickresto", href: "/settings/integrations/quickresto", description: "Касса, склад и создание сотрудников",
      status: qrReady ? "Работает" : qr?.status === "disabled" ? "Выключено" : qr ? "Требует внимания" : "Не настроено",
      tone: qrReady ? "success" : qr && qr.status !== "disabled" ? "warning" : "neutral",
      detail: qrReady && qr?.last_tested_at ? <>Проверено <LocalDateTime value={qr.last_tested_at} variant="dayTime" /></> : qr ? "Подключение не проверено" : "Подключите учётную запись" },
  ];

  const guests: Card[] = [
    { title: "Telegram-бот гостей", provider: "bot", href: "/settings/integrations/bot", description: "Предпочтения гостей из бота в карточке гостя",
      status: botState.label, tone: botState.tone,
      detail: botError ?? (bot?.last_ok_at ? <>Последний опрос <LocalDateTime value={bot.last_ok_at} variant="dayTime" /></> : bot ? "Опросов ещё не было" : "Подключите бота гостей") },
  ];

  // Банки видит только владелец: остальным карточки нет вовсе.
  const bankAlerts = (banks ?? []).flatMap(b => b.health.alert ? [b.health.alert.text] : []);
  const bankUpdated = (banks ?? []).flatMap(b => b.last_synced_at ?? []).sort().at(-1);
  const bankState = !banks?.length ? { status: "Не настроено", tone: "neutral" as const }
    : bankAlerts.length ? { status: "Требует внимания", tone: "warning" as const }
    : banks.length === 1 ? { status: banks[0].health.label, tone: banks[0].health.tone }
    : banks.some(b => b.health.tone === "success") ? { status: "Работает", tone: "success" as const } : { status: banks[0].health.label, tone: banks[0].health.tone };
  const finance: Card[] = banks ? [
    { title: "Банки", provider: "banks", href: "/settings/integrations/banks", description: "Выписки расчётных счетов в Сбере и Т‑Банке", ...bankState,
      detail: bankAlerts[0] ?? (bankUpdated ? <>{countRu(banks.length, "счёт", "счёта", "счетов")}, обновлено <LocalDateTime value={bankUpdated} variant="dayTime" /></> : banks.length ? "Выписка ещё не загружалась" : "Подключите расчётный счёт") },
  ] : [];
  // Копия Adesk включается на сервере: пока её нет, карточки тоже нет.
  if (adesk) finance.push({ title: "Adesk", provider: "adesk", href: "/settings/integrations/adesk", description: "Копия операций и остатков для перехода в Sheerly",
    status: adesk.health.alert ? "Требует внимания" : adesk.health.label, tone: adesk.health.tone,
    detail: adesk.health.alert ?? (adesk.last_synced_at ? <>Обновлено <LocalDateTime value={adesk.last_synced_at} variant="dayTime" /></> : "Загружаем историю") });

  return <PageFrame className="flex flex-col gap-6">
    <Breadcrumbs items={[{ label: "Настройки" }, { label: "Интеграции" }]} />
    <TablePageHeader title="Интеграции" />
    {params.quickresto === "done" ? <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">Загрузка из Quick Resto завершена</p> : null}
    {failed ? <IntegrationWarning action={<Link href="/settings/integrations/telegram#undelivered" className="shrink-0 text-sm font-medium text-brand hover:underline">Разобраться</Link>}>
      Telegram не доставил {failed} {pluralRu(failed, "сообщение", "сообщения", "сообщений")}
    </IntegrationWarning> : null}
    <Group title="Найм" cards={hiring} />
    <Group title="Касса и склад" cards={pos} />
    <Group title="Гости" cards={guests} />
    {finance.length ? <Group title="Финансы" cards={finance} /> : null}
  </PageFrame>;
}

function Group({ title, cards }: { title: string; cards: Card[] }) {
  return <section aria-label={title} className="space-y-3">
    <h2 className="text-base font-semibold">{title}</h2>
    <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">{cards.map(card => <Link key={card.title} href={card.href}
      className="group flex min-w-0 items-center gap-4 rounded-lg border bg-card p-4 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand motion-reduce:transition-none">
      <IntegrationLogo provider={card.provider} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2"><h3 className="text-base font-semibold">{card.title}</h3><IntegrationStatus tone={card.tone}>{card.status}</IntegrationStatus></div>
        <p className="break-words text-[13px] text-muted-foreground">{card.description}</p>
        <p className="break-words text-xs text-muted-foreground">{card.detail}</p>
      </div>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" aria-hidden="true" />
    </Link>)}</div>
  </section>;
}

