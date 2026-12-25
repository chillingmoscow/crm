"use client";
import type { ReactNode } from "react";
import { ColorDot } from "@/components/ui/color-dot";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { SummaryAction, SummaryCard } from "@/components/shared/card-layout";
import { Metric, MetricStrip } from "@/components/shared/metric-strip";
import { AnimatedMoney } from "@/components/shared/animated-money";
import { formatRub, Money } from "@/components/shared/money";
import {
  effectiveMetrics,
  metricHints,
  metricLabels,
  type MetricKey,
  type SalesDay,
  type SalesEvent,
} from "@/lib/sales/types";
import { formatCount, money } from "@/lib/sales/format";
import { formatDayMonthTime } from "@/lib/format/date";
import { cn } from "@/lib/utils";
import { TimelineSkeleton } from "../../_components/section-skeleton";
import {
  cashSummary,
  financeSummary,
  movementsSummary,
  settlementSummary,
  type DayChecks,
} from "./day-checks";

const isCount = (k: MetricKey) => k === "checks";
export const showMetric = (k: MetricKey, v: number | null | undefined) =>
  isCount(k) ? formatCount(v ?? null) : money(v ?? null);

/**
 * Значение показателя по Quick Resto, без ручных исправлений. Бар и чаевые
 * со сбором считаются из составляющих, как в `effectiveMetrics`.
 */
export function quickRestoValue(day: SalesDay, k: MetricKey): number | null {
  return effectiveMetrics({ calculated: day.calculated, overrides: {} })[k];
}

/** Строки «Кальяны: 236 000 ₽ → 239 100 ₽» из события исправления. */
export function eventChangeLines(event: SalesEvent): string[] {
  if (event.kind === "exclusion") {
    const x = event.changes.exclusion as {
      orders?: number[];
      amount?: number;
      items?: { title: string; quantity: number }[];
    };
    return [
      ...(x.items ?? []).map((i) => `${i.title}: ${formatCount(i.quantity)} шт.`),
      `Чек № ${(x.orders ?? []).join(", № ")}, сумма ${formatRub(x.amount ?? null, { fraction: "auto" })}`,
    ];
  }
  return Object.entries(event.changes).map(([k, raw]) => {
    const c = raw as { before: unknown; after: unknown; reset?: boolean };
    const label =
      k === "note" ? "Заметка" : (metricLabels[k as MetricKey] ?? "Показатель");
    const fmt = (v: unknown) =>
      k === "note" ? String(v || "—") : showMetric(k as MetricKey, v as number | null);
    return `${label}: ${fmt(c.before)} → ${fmt(c.after)}${c.reset ? ", возвращено значение Quick Resto" : ""}`;
  });
}

/** Гостевые чеки смены (без Staff); у старых смен их нет до обновления. */
export function guestChecks(day: SalesDay | null | undefined): number | null {
  const n = day?.source_summary?.guest_checks;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** Тот же день недели неделей раньше: «к прошлой пятнице» и «за прошлую пятницу». */
function lastWeekday(date: string) {
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  return [
    ["к прошлому воскресенью", "за прошлое воскресенье"],
    ["к прошлому понедельнику", "за прошлый понедельник"],
    ["к прошлому вторнику", "за прошлый вторник"],
    ["к прошлой среде", "за прошлую среду"],
    ["к прошлому четвергу", "за прошлый четверг"],
    ["к прошлой пятнице", "за прошлую пятницу"],
    ["к прошлой субботе", "за прошлую субботу"],
  ][day];
}

function Compare({
  now,
  before,
  percent = true,
  date,
}: {
  now: number | null;
  before: number | null;
  percent?: boolean;
  date: string;
}) {
  const [base, missing] = lastWeekday(date);
  if (now === null || before === null || (percent && before === 0))
    return <>Нет данных {missing}</>;
  const diff = percent ? Math.round(((now - before) / Math.abs(before)) * 100) : now - before;
  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
  return (
    <span className={diff > 0 ? "text-emerald-700 dark:text-emerald-400" : undefined}>
      {sign}
      {new Intl.NumberFormat("ru-RU").format(Math.abs(diff))}
      {percent ? " %" : ""} {base}
    </span>
  );
}

/** Последнее исправление показателя: кто, когда и почему. */
function lastAdjustment(events: SalesEvent[] | null, key: MetricKey) {
  return events?.find(
    (e) => e.kind === "adjustment" && key in e.changes && !(e.changes[key] as { reset?: boolean })?.reset,
  );
}

function Row({
  day,
  k,
  label,
  strong = false,
  swatch,
  share,
}: {
  day: SalesDay;
  k: MetricKey;
  label?: string;
  strong?: boolean;
  swatch?: string;
  share?: string;
}) {
  const value = effectiveMetrics(day)[k];
  const overridden = k in day.overrides;
  return (
    <div
      className={cn(
        "flex items-center gap-2.5 text-sm",
        strong && "border-t pt-2.5 font-semibold",
      )}
    >
      {swatch && <span aria-hidden className={cn("size-2.5 shrink-0 rounded-[3px]", swatch)} />}
      <dt
        className={cn("min-w-0 flex-1", !strong && !swatch && "text-muted-foreground")}
        data-tip={metricHints[k]}
      >
        {label ?? metricLabels[k]}
      </dt>
      {overridden && (
        <span
          data-tip={`Исправлено вручную. Quick Resto: ${showMetric(k, quickRestoValue(day, k))}`}
          className="inline-flex"
        >
          <ColorDot color="purple" size="sm" />
          <span className="sr-only">Исправлено вручную</span>
        </span>
      )}
      <dd className={cn("tabular-nums", !strong && "font-medium")}>
        {isCount(k) ? formatCount(value) : <Money value={value} fraction="auto" />}
      </dd>
      {share !== undefined && (
        <span className="w-12 text-right tabular-nums text-muted-foreground">{share}</span>
      )}
    </div>
  );
}

/** Под блоком: исправленные показатели — что было, почему, кто и когда. */
function Adjusted({
  day,
  keys,
  events,
  timezone,
}: {
  day: SalesDay;
  keys: MetricKey[];
  events: SalesEvent[] | null;
  timezone: string;
}) {
  const own = keys.filter((k) => k in day.overrides);
  if (!own.length) return null;
  return (
    <div className="space-y-1.5">
      {own.map((k) => {
        const e = lastAdjustment(events, k);
        return (
          <p
            key={k}
            className="rounded-lg bg-violet-500/10 px-3 py-2 text-[13px] leading-snug text-foreground/80"
          >
            {metricLabels[k]} исправлено: было {showMetric(k, quickRestoValue(day, k))}
            {e?.reason && <span className="block break-words">Причина: {e.reason}</span>}
            {e && (
              <span className="block text-foreground/60">
                {e.actor_name || "Сотрудник"}, {formatDayMonthTime(e.created_at, new Date(), timezone)}
              </span>
            )}
          </p>
        );
      })}
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-4 rounded-[14px] border bg-card p-5">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** Вкладка «Показатели»: только чтение; правка — в панели «Исправить показатели». */
export function DayMetrics({
  day,
  lastWeek,
  events,
  timezone,
  canAdjust,
  onEditNote,
  exclusions,
}: {
  day: SalesDay;
  /** Тот же день прошлой недели; `undefined` — ещё грузится. */
  lastWeek: SalesDay | null | undefined;
  events: SalesEvent[] | null;
  timezone: string;
  canAdjust: boolean;
  onEditNote: () => void;
  /** Блок «Не учитывается в оплате труда». */
  exclusions?: ReactNode;
}) {
  const m = effectiveMetrics(day);
  const before = lastWeek ? effectiveMetrics(lastWeek) : null;
  const guests = guestChecks(day);
  const guestsBefore = guestChecks(lastWeek);
  const average = guests && m.turnover !== null ? m.turnover / guests : null;
  const averageBefore =
    guestsBefore && before?.turnover != null ? before.turnover / guestsBefore : null;
  const pct = (part: number | null) =>
    part !== null && m.turnover ? Math.round((part / m.turnover) * 100) : null;
  const hookahShare = pct(m.hookah);
  const barShare = pct(m.bar);
  const tipsShare = pct(m.tips_total);
  const compare = (now: number | null, was: number | null, percent = true) =>
    lastWeek === undefined ? undefined : (
      <Compare now={now} before={lastWeek ? was : null} percent={percent} date={day.business_date} />
    );
  const width = (share: number | null) =>
    `${Math.max(0, Math.min(100, share ?? 0))}%`;

  return (
    <div className="space-y-5">
      <MetricStrip label="Показатели смены">
        <Metric
          primary
          label={metricLabels.turnover}
          value={<AnimatedMoney value={m.turnover} />}
          hint={compare(m.turnover, before?.turnover ?? null)}
        />
        <Metric
          label="Гостевые чеки"
          value={guests === null ? "—" : formatCount(guests)}
          hint={
            guests === null
              ? "Появятся после обновления смены"
              : compare(guests, guestsBefore, false)
          }
        />
        <Metric
          label="Средний чек гостя"
          value={<AnimatedMoney value={average} />}
          hint={average === null ? "Нет гостевых чеков" : compare(average, averageBefore)}
        />
        <Metric
          label={metricLabels.tips_total}
          value={<AnimatedMoney value={m.tips_total} />}
          hint={tipsShare === null ? undefined : `${tipsShare} % от оборота`}
        />
      </MetricStrip>

      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Block title="Из чего оборот">
          {m.turnover === null ? (
            <p className="text-sm text-muted-foreground">Оборот ещё не посчитан</p>
          ) : (
            <>
              <div aria-hidden className="flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-muted">
                <div className="bg-brand" style={{ width: width(hookahShare) }} />
                <div className="bg-brand/40" style={{ width: width(barShare) }} />
              </div>
              <dl className="flex flex-col gap-2.5">
                <Row day={day} k="hookah" swatch="bg-brand" share={hookahShare === null ? "—" : `${hookahShare} %`} />
                <Row day={day} k="bar" swatch="bg-brand/40" share={barShare === null ? "—" : `${barShare} %`} />
              </dl>
            </>
          )}
          <Adjusted day={day} keys={["turnover", "hookah", "bar"]} events={events} timezone={timezone} />
        </Block>
        <Block title="Чаевые и сервисный сбор">
          <dl className="flex flex-col gap-2.5">
            <Row day={day} k="tips" />
            <Row day={day} k="service" />
            <Row day={day} k="tips_total" label="Вместе" strong />
          </dl>
          <Adjusted day={day} keys={["tips", "service", "tips_total"]} events={events} timezone={timezone} />
        </Block>
        <Block title="Чеки">
          <dl className="flex flex-col gap-2.5">
            <Row day={day} k="checks" label="Всего чеков" />
            <div className="flex items-center gap-2.5 text-sm">
              <dt className="min-w-0 flex-1 text-muted-foreground">из них гостевых</dt>
              <dd className="font-medium tabular-nums">{formatCount(guests)}</dd>
            </div>
            <Row day={day} k="staff_checks" />
          </dl>
          <Adjusted day={day} keys={["checks", "staff_checks"]} events={events} timezone={timezone} />
        </Block>
        <Block title="Сверх оборота">
          <dl className="flex flex-col gap-2.5">
            <Row day={day} k="deposits" />
            <Row day={day} k="parking" />
            <Row day={day} k="taxi" />
          </dl>
          <Adjusted day={day} keys={["deposits", "parking", "taxi"]} events={events} timezone={timezone} />
        </Block>
      </div>

      {exclusions}

      {(day.note || canAdjust) && (
        <section className="flex flex-col gap-2 rounded-[14px] border bg-card p-5">
          <header className="flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold">Заметка к смене</h2>
            {canAdjust && (
              <button
                type="button"
                className="text-[13px] font-medium text-brand transition-colors hover:text-brand/80"
                onClick={onEditNote}
              >
                {day.note ? "Изменить" : "Добавить"}
              </button>
            )}
          </header>
          <p
            className={cn(
              "whitespace-pre-wrap break-words text-sm",
              !day.note && "text-muted-foreground",
            )}
          >
            {day.note || "Заметки нет"}
          </p>
        </section>
      )}
    </div>
  );
}

export const eventTitle = (event: SalesEvent) =>
  event.kind === "exclusion"
    ? (event.changes.exclusion as { restored?: boolean })?.restored
      ? "Позиции возвращены в оплату труда"
      : "Позиции исключены из оплаты труда"
    : event.kind === "adjustment"
    ? "Исправлены показатели"
    : event.kind === "import"
      ? "Смена перенесена"
      : "Показатели обновлены из Quick Resto";
const eventWho = (event: SalesEvent) =>
  event.kind === "adjustment" || event.kind === "exclusion"
    ? event.actor_name || "Сотрудник"
    : event.kind === "import"
      ? "Перенос из прежнего учёта"
      : null;

/** Сводка вкладки «Показатели»: состояние сверок и последние изменения. */
export function DayMetricsAside({
  checks,
  events,
  eventsError,
  timezone,
  onOpenCash,
  onOpenHistory,
}: {
  checks: DayChecks;
  events: SalesEvent[] | null;
  eventsError: string | null;
  timezone: string;
  onOpenCash: () => void;
  onOpenHistory: () => void;
}) {
  const rows = [
    { label: "Поступления", summary: settlementSummary(checks) },
    { label: "Касса", summary: cashSummary(checks) },
    { label: "Инкассации", summary: movementsSummary(checks) },
    { label: "Проведение", summary: financeSummary(checks) },
  ].filter((r) => r.summary);
  return (
    <>
      {!!rows.length && (
        <SummaryCard
          title="Сверки дня"
          action={<SummaryAction onClick={onOpenCash}>Открыть «Кассу»</SummaryAction>}
        >
          <dl className="flex flex-col gap-2.5">
            {rows.map((r) => (
              <div key={r.label} className="flex items-center justify-between gap-3 text-sm">
                <dt>{r.label}</dt>
                <dd className="min-w-0">
                  {r.summary!.loading ? (
                    <Skeleton className="h-5 w-20 rounded-full" />
                  ) : (
                    <StatusBadge tone={r.summary!.tone} tip={r.summary!.hint}>
                      {r.summary!.label}
                    </StatusBadge>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </SummaryCard>
      )}
      <SummaryCard
        title="Последние изменения"
        action={<SummaryAction onClick={onOpenHistory}>Вся история</SummaryAction>}
      >
        {eventsError ? (
          <p className="text-[13px] text-destructive">Не удалось загрузить историю</p>
        ) : events === null ? (
          <TimelineSkeleton label="Загружаем историю" />
        ) : events.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">Изменений пока нет</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {events.slice(0, 3).map((event) => {
              const who = eventWho(event);
              return (
                <li key={event.id} className="flex flex-col gap-0.5">
                  <span className="text-sm font-medium">{eventTitle(event)}</span>
                  <span className="text-xs text-muted-foreground">
                    {formatDayMonthTime(event.created_at, new Date(), timezone)}
                    {who ? ` · ${who}` : ""}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </SummaryCard>
    </>
  );
}
