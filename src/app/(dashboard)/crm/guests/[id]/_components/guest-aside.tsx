"use client";
import { AsideInfo } from "@/components/shared/card-aside";
import { SummaryAction, SummaryCard, SummaryRow, SummaryStat } from "@/components/shared/card-layout";
import { Skeleton } from "@/components/ui/skeleton";
import { plural } from "@/lib/guests/card";
import { guestHistoryActions, type GuestDetail } from "@/lib/guests/types";
import type { GuestVisitSummary, GuestVisits } from "@/lib/guests/visits";
import { shortDate } from "../../_components/guest-ui";

/**
 * Боковая панель «Сводка» страницы гостя: то, чего нет во вкладках-формах —
 * цифры визитов, любимые столы, условия Quick Resto, последние изменения и
 * «О госте». Порядок — docs/design-system.md, «Карточка сущности».
 */
export function GuestAside({
  guest,
  visits,
  summary,
  onOpenVisits,
  onOpenHistory,
}: {
  guest: GuestDetail;
  visits: GuestVisits | null;
  summary: GuestVisitSummary | null;
  onOpenVisits: () => void;
  onOpenHistory: () => void;
}) {
  const source = guest.legacyId ? "Glide" : guest.qrId ? "Quick Resto" : "Карточка заведения";
  return (
    <>
      {visits === null ? (
        <Skeleton className="h-40 rounded-[14px]" />
      ) : visits.canView && summary ? (
        <SummaryCard
          title="Визиты"
          action={summary.came || summary.upcoming ? <SummaryAction onClick={onOpenVisits}>Все визиты</SummaryAction> : undefined}
        >
          {summary.came || summary.upcoming ? (
            <>
              <div className="grid grid-cols-2 gap-4">
                <SummaryStat label="Приходили" value={summary.came} hint={plural(summary.came, "раз", "раза", "раз")} />
                <SummaryStat
                  label="Гостей за столом"
                  value={summary.avgParty != null ? summary.avgParty.toLocaleString("ru-RU") : "—"}
                  hint={summary.avgParty != null ? "в среднем" : undefined}
                />
              </div>
              <dl className="flex flex-col gap-2 border-t pt-3">
                <SummaryRow label="Последний">
                  {summary.lastVisit ? shortDate(summary.lastVisit.businessDate) : "—"}
                </SummaryRow>
                <SummaryRow label="Ближайший резерв">
                  {summary.next ? `${shortDate(summary.next.businessDate)}, ${summary.next.time}` : "—"}
                </SummaryRow>
                {summary.firstVisit && summary.firstVisit !== summary.lastVisit && (
                  <SummaryRow label="Первый">{shortDate(summary.firstVisit.businessDate)}</SummaryRow>
                )}
                <SummaryRow label="Не пришли">
                  <span className={summary.noShows ? "text-destructive" : undefined}>
                    {summary.noShows ? `${summary.noShows} из ${summary.came + summary.noShows}` : "ни разу"}
                  </span>
                </SummaryRow>
                <SummaryRow label="Опоздания">
                  {summary.late ? `${summary.late} ${plural(summary.late, "раз", "раза", "раз")}` : "нет"}
                </SummaryRow>
                {guest.canDetails && guest.usualTime && (
                  <SummaryRow label="Обычно бывает">{guest.usualTime.replace(/^обычно /, "")}</SummaryRow>
                )}
              </dl>
            </>
          ) : (
            <p className="text-[13px] text-muted-foreground">Визитов пока не было</p>
          )}
        </SummaryCard>
      ) : null}

      {summary && summary.favoriteTables.length > 0 && (
        <SummaryCard title="Любимые столы">
          <dl className="flex flex-col gap-2">
            {summary.favoriteTables.map((t) => (
              <SummaryRow key={t.name} label={t.name}>
                {t.count} {plural(t.count, "визит", "визита", "визитов")}
              </SummaryRow>
            ))}
          </dl>
        </SummaryCard>
      )}

      {summary && guest.canDetails && (summary.hookahMixes.length > 0 || summary.wantsConsole || summary.wantsVip || summary.wishes.length > 0) && (
        <SummaryCard title="По резервам">
          <dl className="flex flex-col gap-2">
            {summary.hookahMixes.length > 0 && <SummaryRow label="Кальян">{summary.hookahMixes.slice(0, 2).join(", ")}</SummaryRow>}
            {summary.wantsConsole && (
              <SummaryRow label="Приставка">{summary.wantsConsole === "ps5" ? "PlayStation 5" : "PlayStation 4"}</SummaryRow>
            )}
            {summary.wantsVip && <SummaryRow label="Стол">Просит VIP</SummaryRow>}
          </dl>
          {summary.wishes.length > 0 && (
            <ul className="flex flex-col gap-1.5 border-t pt-3 text-[13px] text-muted-foreground">
              {summary.wishes.map((w) => (
                <li key={w} className="line-clamp-2">«{w}»</li>
              ))}
            </ul>
          )}
        </SummaryCard>
      )}

      {(guest.qrId != null || guest.data.groupTitle) && (
        <SummaryCard title="Quick Resto">
          <dl className="flex flex-col gap-2">
            <SummaryRow label="Группа">{guest.data.groupTitle ?? "Без группы"}</SummaryRow>
            <SummaryRow label="Скидка">
              {guest.data.discountPercent != null ? `${guest.data.discountPercent}%` : "—"}
            </SummaryRow>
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
          { label: "Источник", value: source },
          ...(guest.qrId != null ? [{ label: "ID в Quick Resto", value: String(guest.qrId) }] : []),
        ]}
      />
    </>
  );
}
