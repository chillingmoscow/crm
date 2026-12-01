"use client";
import { AsideInfo } from "@/components/shared/card-aside";
import { SummaryAction, SummaryCard, SummaryRow, SummaryStat } from "@/components/shared/card-layout";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateCell } from "@/lib/format/date";
import { originGroups, plural } from "@/lib/guests/card";
import { guestIntervalText } from "@/lib/guests/status";
import { guestHistoryActions, type GuestDetail, type GuestOrigin } from "@/lib/guests/types";
import type { GuestVisitSummary, GuestVisits } from "@/lib/guests/visits";
import { portraitTableText, portraitUsualTime, type GuestPortrait } from "@/lib/guests/portrait";
import { cn } from "@/lib/utils";
import { shortDate } from "../../_components/guest-ui";

const originNames: Record<GuestOrigin["source"], string> = {
  notion: "Notion",
  glide: "Glide",
  bot: "Telegram-бот",
};

/**
 * Строки «Источник» в «О госте» — по одной на источник и дату карточки в нём
 * («Notion · карточка от 01.03.2022»). Несколько страниц Notion одного гостя с одной датой —
 * одна строка с числом страниц («… · 3 страницы»).
 * Источники приходят только с правом на подробности: без него показываем лишь то, что
 * известно и так (перенос из Glide, связь с Quick Resto), и не утверждаем «Заведён в CRM».
 * Даты источника — рабочие даты заведения (`YYYY-MM-DD`), пояс их не сдвигает.
 */
function sourceRows(guest: GuestDetail): { label: string; value: string }[] {
  const row = (value: string) => ({ label: "Источник", value });
  if (!guest.origins) {
    if (guest.legacyId) return [row(originNames.glide)];
    return guest.qrId != null ? [row("Quick Resto")] : [];
  }
  if (guest.origins.length === 0) return [row(guest.qrId != null ? "Quick Resto" : "Заведён в CRM")];
  return originGroups(guest.origins).map((o) => {
    const date = formatDateCell(o.createdAt);
    const pages =
      o.pages > 1
        ? ` · ${o.pages} ${o.source === "notion" ? plural(o.pages, "страница", "страницы", "страниц") : plural(o.pages, "запись", "записи", "записей")}`
        : "";
    return row((date ? `${originNames[o.source]} · карточка от ${date}` : originNames[o.source]) + pages);
  });
}

/**
 * Строки блока «Quick Resto»: регистрация клиента и его чеки в этом заведении — только
 * известные. Чеки — факты визитов, их видит каждый, кто видит гостя; регистрация — только
 * с правом на подробности. Число чеков и первый чек — когда чеки прочитаны целиком.
 * Даты — рабочие даты заведения, пояс их не сдвигает.
 */
function qrStatsRows(guest: GuestDetail): { label: string; value: string }[] {
  const s = guest.qrStats;
  if (!s) return [];
  const rows: { label: string; value: string | null }[] = [
    { label: "Регистрация", value: formatDateCell(s.createdAt) },
    { label: "Чеков", value: s.checks != null ? s.checks.toLocaleString("ru-RU") : null },
    { label: "Первый чек", value: formatDateCell(s.firstCheckAt) },
    { label: "Последний чек", value: formatDateCell(s.lastCheckAt) },
  ];
  return rows.flatMap((r) => (r.value ? [{ label: r.label, value: r.value }] : []));
}

/**
 * Боковая панель «Сводка» страницы гостя: то, чего нет во вкладках-формах —
 * цифры визитов, любимые столы, условия Quick Resto, последние изменения и
 * «О госте». Порядок — docs/design-system.md, «Карточка сущности».
 *
 * «Приходили» и «Первый» — из метрик гостя (все источники: резервы, чеки, в том числе чеки
 * накоплений Quick Resto, Notion — те же числа, от которых считается статус); «Обычно бывает»
 * и любимые столы — из портрета (чеки и резервы). Это факты визитов: их видит каждый, кто
 * видит гостя. Неявки, опоздания, ближайший резерв и гостей за столом — только из резервов
 * и с доступом к «Резервам»; «Резервов пока не было» — тоже только про резервы.
 * Портрет не загрузился — числа из резервов, как раньше.
 */
export function GuestAside({
  guest,
  visits,
  summary,
  portrait,
  onOpenVisits,
  onOpenHistory,
}: {
  guest: GuestDetail;
  visits: GuestVisits | null;
  summary: GuestVisitSummary | null;
  /** Портрет по чекам и резервам; null — не загрузился. */
  portrait: GuestPortrait | null;
  onOpenVisits: () => void;
  onOpenHistory: () => void;
}) {
  // «Последний» — то же значение, что «Последний визит» в списке гостей (база считает его
  // одним правилом: резервы с сегодняшним, чеки Quick Resto, Notion).
  const lastVisit = guest.lastVisitAt ?? null;
  const qrUrl = guest.qrUrl ?? null;
  // «Обычно раз в 7 дней» — обычный перерыв между визитами (медиана), тот же, от которого
  // считаются «Остывает» и «Пропал»; меньше дня или не посчитан — строки нет.
  const interval = guestIntervalText(guest.intervalDays);
  const intervalLine = interval ? <p className="text-[13px] text-muted-foreground">{interval}</p> : null;
  const resv = visits?.canView && summary ? summary : null;
  const hasResv = !!resv && (resv.came > 0 || resv.upcoming > 0);
  const came = portrait?.metrics?.visitsTotal ?? resv?.came ?? null;
  const first = portrait?.metrics?.firstVisit ?? resv?.firstVisit?.businessDate ?? null;
  const usual = (
    portrait ? portraitUsualTime(portrait) : guest.canDetails ? (guest.usualTime ?? null) : null
  )?.replace(/^обычно /, "");
  const visited = hasResv || (came ?? 0) > 0 || !!lastVisit;
  const tables = portrait
    ? portrait.tables.map((t) => ({ key: `${t.name}|${t.title ?? ""}`, label: portraitTableText(t), count: t.visits }))
    : (summary?.favoriteTables ?? []).map((t) => ({ key: t.name, label: t.name, count: t.count }));
  const showAll = hasResv || (portrait?.lastVisits.length ?? 0) > 0;
  return (
    <>
      {visits === null ? (
        <Skeleton className="h-40 rounded-[14px]" />
      ) : resv || visited ? (
        <SummaryCard
          title="Визиты"
          action={showAll ? <SummaryAction onClick={onOpenVisits}>Все визиты</SummaryAction> : undefined}
        >
          {visited ? (
            <>
              {(came != null || hasResv) && (
                <div className="grid grid-cols-2 gap-4">
                  {came != null && (
                    <SummaryStat label="Приходили" value={came} hint={plural(came, "раз", "раза", "раз")} />
                  )}
                  {hasResv && resv && (
                    <SummaryStat
                      label="Гостей за столом"
                      value={resv.avgParty != null ? resv.avgParty.toLocaleString("ru-RU") : "—"}
                      hint={resv.avgParty != null ? "в среднем" : undefined}
                    />
                  )}
                </div>
              )}
              <dl className={cn("flex flex-col gap-2", (came != null || hasResv) && "border-t pt-3")}>
                <SummaryRow label="Последний">{lastVisit ? shortDate(lastVisit) : "—"}</SummaryRow>
                {hasResv && resv && (
                  <SummaryRow label="Ближайший резерв">
                    {resv.next ? `${shortDate(resv.next.businessDate)}, ${resv.next.time}` : "—"}
                  </SummaryRow>
                )}
                {first && first !== lastVisit && <SummaryRow label="Первый">{shortDate(first)}</SummaryRow>}
                {hasResv && resv && (
                  <>
                    <SummaryRow label="Не пришли">
                      <span className={resv.noShows ? "text-destructive" : undefined}>
                        {resv.noShows ? `${resv.noShows} из ${resv.came + resv.noShows}` : "ни разу"}
                      </span>
                    </SummaryRow>
                    <SummaryRow label="Опоздания">
                      {resv.late ? `${resv.late} ${plural(resv.late, "раз", "раза", "раз")}` : "нет"}
                    </SummaryRow>
                  </>
                )}
                {usual && <SummaryRow label="Обычно бывает">{usual}</SummaryRow>}
              </dl>
              {intervalLine}
              {/* Резервов не было, но гость бывал: чек Quick Resto или визит из Notion. */}
              {resv && !hasResv && <p className="text-[13px] text-muted-foreground">Резервов пока не было</p>}
            </>
          ) : (
            <p className="text-[13px] text-muted-foreground">Визитов пока не было</p>
          )}
        </SummaryCard>
      ) : null}

      {tables.length > 0 && (
        <SummaryCard title="Любимые столы">
          <dl className="flex flex-col gap-2">
            {tables.map((t) => (
              <SummaryRow key={t.key} label={t.label}>
                {t.count} {plural(t.count, "визит", "визита", "визитов")}
              </SummaryRow>
            ))}
          </dl>
        </SummaryCard>
      )}

      {(guest.qrId != null || guest.data.groupTitle) && (
        <SummaryCard title="Quick Resto">
          <dl className="flex flex-col gap-2">
            <SummaryRow label="Группа">{guest.data.groupTitle ?? "Без группы"}</SummaryRow>
            <SummaryRow label="Скидка">
              {guest.data.discountPercent != null ? `${guest.data.discountPercent}%` : "—"}
            </SummaryRow>
            {qrStatsRows(guest).map((r) => (
              <SummaryRow key={r.label} label={r.label}>
                {r.value}
              </SummaryRow>
            ))}
          </dl>
          {guest.data.sourceMissing && (
            <p className="text-[13px] text-amber-700 dark:text-amber-400">
              Гостя нет в текущей базе Quick Resto. Карточка сохранена
            </p>
          )}
        </SummaryCard>
      )}

      {guest.history.length > 0 && (
        <SummaryCard
          title="Последние изменения"
          action={<SummaryAction onClick={onOpenHistory}>Вся история</SummaryAction>}
        >
          <ol className="flex flex-col gap-3">
            {guest.history.slice(0, 3).map((h) => (
              <li key={h.id} className="flex flex-col gap-0.5 text-[13px]">
                <span className="font-medium">{guestHistoryActions[h.action] ?? "Карточка обновлена"}</span>
                <span className="text-xs text-muted-foreground">
                  {h.actor_name} · {shortDate(h.created_at)}
                </span>
              </li>
            ))}
          </ol>
        </SummaryCard>
      )}

      <AsideInfo
        title="О госте"
        id={guest.id}
        createdLabel="Создана"
        updatedLabel="Изменена"
        createdAt={guest.createdAt}
        createdByName={null}
        updatedAt={guest.updatedAt}
        updatedByName={null}
        extraRows={[
          ...sourceRows(guest),
          ...(guest.qrId != null ? [{ label: "ID в Quick Resto", value: String(guest.qrId), href: qrUrl }] : []),
        ]}
      />
    </>
  );
}
