"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { CalendarPlus, CalendarX2, ChevronRight, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { SegmentSwitch } from "@/components/shared/segment-switch";
import { formatRub } from "@/components/shared/money";
import { formatDateCell } from "@/lib/format/date";
import { cn } from "@/lib/utils";
import { plural } from "@/lib/guests/card";
import { lastVisitTitle, portraitVisitItemsText, type GuestPortrait, type GuestPortraitVisit } from "@/lib/guests/portrait";
import {
  LATE_VISIT_MIN,
  filterVisits,
  groupVisitsByMonth,
  visitHappened,
  visitUpcoming,
  type GuestVisit,
  type GuestVisits,
  type VisitFilter,
} from "@/lib/guests/visits";

const CONSOLE: Record<string, string> = { ps4: "PlayStation 4", ps5: "PlayStation 5" };

export function visitStatus(v: GuestVisit, today: string | null): { label: string; tone: StatusTone } {
  switch (v.state) {
    case "finished":
      return { label: "Пришли", tone: "success" };
    case "seated":
      return { label: "В зале", tone: "accent" };
    case "no_show":
      return v.cashResolved ? { label: "Не пришли (автоматически)", tone: "neutral" } : { label: "Не пришли", tone: "warning" };
    case "cancelled":
      return { label: "Отменён", tone: "neutral" };
    default:
      return visitUpcoming(v, today)
        ? { label: v.confirmed ? "Ждём" : "Не подтверждён", tone: v.confirmed ? "info" : "warning" }
        : { label: "Не отмечен", tone: "neutral" };
  }
}

/** Подробности визита одной серой строкой: пожелания, кальян, приставка, депозит, опоздание. */
function visitDetails(v: GuestVisit, multiVenue: boolean): string[] {
  const parts: string[] = [];
  if (multiVenue && v.venueName) parts.push(v.venueName);
  if (visitHappened(v) && (v.lateMin ?? 0) >= LATE_VISIT_MIN)
    parts.push(`опоздали на ${v.lateMin} мин`);
  if (v.hookah) parts.push(v.hookah.mix ? `кальян: ${v.hookah.mix}` : "кальян к приходу");
  if (v.wants.console) parts.push(CONSOLE[v.wants.console]);
  if (v.wants.vip) parts.push("хотели VIP");
  if (v.deposit) parts.push(`депозит ${formatRub(v.deposit)}`);
  if (v.wishes) parts.push(v.wishes);
  return parts;
}

function VisitRow({
  v,
  today,
  multiVenue,
  href,
}: {
  v: GuestVisit;
  today: string | null;
  multiVenue: boolean;
  href: string | null;
}) {
  const date = new Date(`${v.businessDate}T12:00:00Z`);
  const status = visitStatus(v, today);
  const details = visitDetails(v, multiVenue);
  const muted = v.state === "cancelled" || v.state === "no_show";
  const body = (
    <>
      <div className="flex w-12 shrink-0 flex-col items-center leading-none">
        <span className={cn("text-[22px] font-semibold tabular-nums", muted && "text-muted-foreground")}>
          {date.getUTCDate()}
        </span>
        <span className="mt-1 text-xs text-muted-foreground">
          {date.toLocaleDateString("ru-RU", { weekday: "short", timeZone: "UTC" })}
        </span>
      </div>
      {/* Тесно (телефон) — статус уходит под текст, а не сжимает его. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1.5">
      <div className="flex min-w-[min(100%,11rem)] flex-1 flex-col gap-1">
        <p className="flex flex-wrap items-center gap-x-2 text-sm font-medium">
          <span className="tabular-nums">{v.time}</span>
          <span aria-hidden className="text-muted-foreground/50">·</span>
          <span>{v.tables.length ? v.tables.join(", ") : "Без стола"}</span>
          <span aria-hidden className="text-muted-foreground/50">·</span>
          <span className="font-normal text-muted-foreground">
            {v.partySize} {plural(v.partySize, "гость", "гостя", "гостей")}
          </span>
        </p>
        {details.length > 0 && (
          <p className="line-clamp-2 text-[13px] text-muted-foreground">{details.join(" · ")}</p>
        )}
      </div>
      <StatusBadge tone={status.tone} className="shrink-0">
        {status.label}
      </StatusBadge>
      </div>
      {href && (
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground/60 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-muted-foreground"
        />
      )}
    </>
  );
  const row = "flex items-center gap-4 px-5 py-3.5";
  return (
    <li className="border-b last:border-0">
      {href ? (
        <Link
          href={href}
          data-tip="Открыть день в «Резервах»"
          className={cn(row, "group transition-colors duration-200 hover:bg-accent/50 focus-visible:bg-accent/50 focus-visible:outline-none")}
        >
          {body}
        </Link>
      ) : (
        <div className={row}>{body}</div>
      )}
    </li>
  );
}

/**
 * Визит из портрета (чеки и резервы этого заведения): дата, столы, сумма чеков дня (с правом
 * на подробности) и позиции. С доступом к «Резервам» нажатие открывает этот день там.
 */
function LastVisitRow({
  v,
  canDetails,
  linked,
  currentYear,
}: {
  v: GuestPortraitVisit;
  canDetails: boolean;
  linked: boolean;
  /** Год сегодняшнего дня заведения: у визитов другого года год подписан. */
  currentYear: number;
}) {
  const date = new Date(`${v.date}T12:00:00Z`);
  const items = portraitVisitItemsText(v.items);
  const title = lastVisitTitle(v);
  const year = date.getUTCFullYear();
  const body = (
    <>
      <div className="flex w-12 shrink-0 flex-col items-center leading-none">
        <span className="text-[22px] font-semibold tabular-nums">{date.getUTCDate()}</span>
        <span className="mt-1 text-xs text-muted-foreground">
          {/* «ноя» — те же сокращения, что в датах таблиц. */}
          {formatDateCell(v.date)?.split("\u00a0")[1]}
        </span>
        {year !== currentYear && <span className="mt-0.5 text-[11px] tabular-nums text-muted-foreground">{year}</span>}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="flex flex-wrap items-center gap-x-2 text-sm font-medium">
          {title && <span>{title}</span>}
          {canDetails && v.total != null && (
            <>
              {title && <span aria-hidden className="text-muted-foreground/50">·</span>}
              <span className="tabular-nums">{formatRub(v.total)}</span>
            </>
          )}
        </p>
        {items && <p className="line-clamp-2 text-[13px] text-muted-foreground">{items}</p>}
      </div>
      {linked && (
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground/60 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-muted-foreground"
        />
      )}
    </>
  );
  const row = "flex items-center gap-4 px-5 py-3.5";
  return (
    <li className="border-b last:border-0">
      {linked ? (
        <Link
          href={`/crm/hall?date=${v.date}`}
          data-tip="Открыть день в «Резервах»"
          className={cn(row, "group transition-colors duration-200 hover:bg-accent/50 focus-visible:bg-accent/50 focus-visible:outline-none")}
        >
          {body}
        </Link>
      ) : (
        <div className={row}>{body}</div>
      )}
    </li>
  );
}

type ReservationsProps = {
  data: GuestVisits | null;
  error: string | null;
  activeVenueId: string;
  /** Ссылка «Новый резерв»; null — нельзя создавать резервы. */
  bookHref: string | null;
  multiVenue: boolean;
};

/**
 * История резервов по месяцам. `compact` — над ней «Последние визиты»: пустые и закрытые
 * состояния — тихой строкой, а не большой заглушкой на всю вкладку.
 */
function ReservationHistory({
  data,
  error,
  activeVenueId,
  bookHref,
  multiVenue,
  compact,
}: ReservationsProps & { compact: boolean }) {
  const [filter, setFilter] = useState<VisitFilter>("all");
  const visits = useMemo(() => data?.visits ?? [], [data]);
  const today = data?.today ?? null;
  const counts = useMemo(
    () => ({
      came: filterVisits(visits, "came", today).length,
      upcoming: filterVisits(visits, "upcoming", today).length,
      no_show: filterVisits(visits, "no_show", today).length,
      cancelled: filterVisits(visits, "cancelled", today).length,
    }),
    [visits, today],
  );
  const groups = useMemo(() => groupVisitsByMonth(filterVisits(visits, filter, today)), [visits, filter, today]);

  if (error)
    return compact ? (
      <p className="px-1 text-sm text-muted-foreground">Не удалось загрузить резервы: {error}</p>
    ) : (
      <EmptyState icon={CalendarX2} title="Не удалось загрузить визиты" description={error} />
    );
  if (!data) return null;
  if (!data.canView)
    return compact ? (
      <p className="flex items-center gap-2 px-1 text-sm text-muted-foreground">
        <Lock className="size-3.5 shrink-0" aria-hidden />
        Резервы гостя видны тем, у кого есть доступ к «Резервам»
      </p>
    ) : (
      <EmptyState
        icon={Lock}
        title="Визиты скрыты"
        description="Визиты гостя видны тем, у кого есть доступ к «Резервам»"
      />
    );
  const book = bookHref ? (
    <Button asChild>
      <Link href={bookHref}>
        <CalendarPlus className="size-4" />
        Новый резерв
      </Link>
    </Button>
  ) : undefined;
  if (!visits.length)
    return compact ? (
      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
        <p className="text-sm text-muted-foreground">Резервов пока не было</p>
        {book}
      </div>
    ) : (
      <EmptyState
        icon={CalendarX2}
        illustration="empty"
        title="Визитов пока нет"
        description="Здесь появятся резервы гостя и посадки без резерва из «Резервов»"
        action={book}
      />
    );

  // Под заголовком «Резервы» (h2) месяцы — уровнем ниже.
  const MonthHeading = compact ? "h3" : "h2";
  const options = [
    { value: "all" as const, label: `Все ${visits.length}` },
    ...(
      [
        ["came", "Пришли"],
        ["upcoming", "Ждём"],
        ["no_show", "Не пришли"],
        ["cancelled", "Отмены"],
      ] as const
    )
      .filter(([k]) => counts[k] > 0)
      .map(([k, l]) => ({ value: k as VisitFilter, label: `${l} ${counts[k]}` })),
  ];

  return (
    <div className="flex flex-col gap-5">
      {options.length > 2 && (
        <div className="max-w-full overflow-x-auto">
          <SegmentSwitch ariaLabel="Какие визиты показать" value={filter} options={options} onChange={setFilter} />
        </div>
      )}
      {groups.map((g) => (
        <section key={g.key} aria-label={g.title} className="flex flex-col gap-2">
          <MonthHeading className="px-1 text-[13px] font-medium text-muted-foreground">{g.title}</MonthHeading>
          <ul className="overflow-hidden rounded-[14px] border bg-card">
            {g.visits.map((v) => (
              <VisitRow
                key={v.id}
                v={v}
                today={today}
                multiVenue={multiVenue}
                href={v.venueId === activeVenueId ? `/crm/hall?date=${v.businessDate}` : null}
              />
            ))}
          </ul>
        </section>
      ))}
      {visits.length >= 500 && (
        <p className="text-center text-[13px] text-muted-foreground">Показаны последние 500 визитов</p>
      )}
    </div>
  );
}

/**
 * Вкладка «Визиты»: сверху «Последние визиты» — по чекам и резервам этого заведения (их
 * видит каждый, кто видит гостя; суммы — с правом на подробности), ниже — история резервов
 * (с доступом к «Резервам»). Последних визитов нет — вкладка такая же, как раньше.
 */
export function GuestVisitsTab({
  portrait,
  canDetails,
  ...rest
}: ReservationsProps & {
  /** Портрет гостя: «Последние визиты» по чекам и резервам; null — не загрузился. */
  portrait: GuestPortrait | null;
  canDetails: boolean;
}) {
  const last = portrait?.lastVisits ?? [];
  const currentYear = Number((rest.data?.today ?? new Date().toISOString()).slice(0, 4));
  if (!last.length) return <ReservationHistory {...rest} compact={false} />;
  return (
    <div className="flex flex-col gap-8">
      <section aria-label="Последние визиты" className="flex flex-col gap-2">
        <h2 className="px-1 text-base font-semibold">Последние визиты</h2>
        <ul className="overflow-hidden rounded-[14px] border bg-card">
          {last.map((v) => (
            <LastVisitRow
              key={v.date}
              v={v}
              canDetails={canDetails}
              linked={rest.data?.canView === true}
              currentYear={currentYear}
            />
          ))}
        </ul>
        {(portrait?.visitDays ?? 0) > last.length && (
          <p className="px-1 text-[13px] text-muted-foreground">
            Показаны последние {last.length} из {portrait?.visitDays} визитов
          </p>
        )}
      </section>
      <section aria-label="Резервы" className="flex flex-col gap-3">
        <h2 className="px-1 text-base font-semibold">Резервы</h2>
        <ReservationHistory {...rest} compact />
      </section>
    </div>
  );
}
