"use client";

import { useMemo, type ReactNode } from "react";
import { AnimatedNumber } from "@/components/shared/animated-money";
import { Metric, MetricStrip } from "@/components/shared/metric-strip";
import { countRu, pluralRu } from "@/lib/format/plural";
import { hallOverview, type HallOverview as HallOverviewData, type HourBar } from "@/lib/hall/overview";
import { formatClock, formatDuration } from "@/lib/hall/time";
import { cn } from "@/lib/utils";
import { useHall } from "./hall-context";

/** Полоса показателей тянется на высоту ряда — вровень с графиком по часам. */
const STRIP_FILL = "h-full [&>div]:h-full";
const percent = (share: number) => Math.round(share * 100);
const formatPercent = (n: number) => `${Math.round(n)} %`;
const formatTurnover = (n: number) => n.toLocaleString("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Единица после числа показателя — серым, меньшим кеглем (как ₽ у сумм). */
function Unit({ children }: { children: ReactNode }) {
  return <span className="ml-1.5 text-[13px] font-medium tracking-normal text-muted-foreground">{children}</span>;
}

/**
 * «Обзор» зала: полоса показателей и загрузка столов по часам — всё по
 * выбранному залу. Числа досчитываются (`AnimatedNumber`), столбики растут при
 * раскрытии; фоновое обновление их не перезапускает.
 */
export function HallOverview() {
  const { scope, nowMin, day, isToday, cashier } = useHall();
  const o = useMemo(
    () => hallOverview(scope.tables, scope.reservations, nowMin, day.dayStartHour, day.reservations, scope.carryOver, cashier),
    [scope, nowMin, day.dayStartHour, day.reservations, cashier],
  );

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
      {isToday ? <TodayMetrics o={o} /> : <DayMetrics o={o} />}
      <HourlyLoad bars={o.bars} />
    </div>
  );
}

/** Другой день: «сейчас» к нему не относится — пик, брони дня и оборачиваемость. */
function DayMetrics({ o }: { o: HallOverviewData }) {
  return (
    <MetricStrip label="Зал за день" className={STRIP_FILL}>
      <Metric
        label="Пик загрузки"
        value={<AnimatedNumber value={o.peak ? percent(o.peak.share) : 0} format={formatPercent} />}
        hint={o.peak ? `в ${formatClock(o.peak.atMin)}` : "резервов нет"}
      />
      <Metric
        label="Резервов на день"
        value={<AnimatedNumber value={o.dayTotal.count} />}
        hint={countRu(o.dayTotal.guests, "гость", "гостя", "гостей")}
      />
      <TurnoverMetric o={o} />
    </MetricStrip>
  );
}

function TurnoverMetric({ o }: { o: HallOverviewData }) {
  return (
    <Metric
      label="Оборачиваемость"
      value={
        <>
          <AnimatedNumber value={o.turnover} digits={1} format={formatTurnover} />
          <Unit>посадки на стол</Unit>
        </>
      }
      hint={
        o.avgSeatMin === null
          ? "резервов пока нет"
          : `в среднем ${formatDuration(Math.round(o.avgSeatMin))} за столом`
      }
    />
  );
}

function TodayMetrics({ o }: { o: HallOverviewData }) {
  return (
    <MetricStrip label="Зал сейчас" className={STRIP_FILL}>
      <Metric
        label="В зале сейчас"
        value={
          <>
            <AnimatedNumber value={o.guestsNow} />
            <Unit>{pluralRu(o.guestsNow, "гость", "гостя", "гостей")}</Unit>
          </>
        }
        hint={`за ${o.busyTables} ${pluralRu(o.busyTables, "столом", "столами", "столами")} из ${o.liveTables}`}
      />
      <Metric
        label="Загрузка"
        value={<AnimatedNumber value={o.loadNow === null ? null : percent(o.loadNow)} format={formatPercent} />}
        hint={o.peak ? `пик в ${formatClock(o.peak.atMin)}: ${percent(o.peak.share)} %` : "дальше резервов нет"}
      />
      <Metric
        label="Ждём сегодня"
        value={
          <>
            <AnimatedNumber value={o.waiting.count} />
            <Unit>{pluralRu(o.waiting.count, "резерв", "резерва", "резервов")}</Unit>
          </>
        }
        hint={
          <>
            {countRu(o.waiting.guests, "гость", "гостя", "гостей")}
            {o.waiting.late > 0 && (
              <>
                {" · "}
                <span className="text-amber-700 dark:text-amber-400">
                  {o.waiting.late} {pluralRu(o.waiting.late, "опаздывает", "опаздывают", "опаздывают")}
                </span>
              </>
            )}
          </>
        }
      />
      <TurnoverMetric o={o} />
    </MetricStrip>
  );
}

const PHASE_BAR: Record<HourBar["phase"], string> = {
  past: "bg-foreground/70",
  now: "bg-brand",
  ahead: "bg-brand/35",
};

/** Загрузка столов по часам: было — тёмным, по броням — светло-синим, текущий час — синим. */
function HourlyLoad({ bars }: { bars: HourBar[] }) {
  const summary = bars.map((b) => `${formatClock(b.hourMin)} — ${percent(b.share)} %`).join(", ");
  return (
    <section
      aria-label="Загрузка столов по часам"
      className="flex h-full flex-col rounded-xl border border-border bg-card px-4 pb-3 pt-4"
      data-testid="hall-hourly-load"
    >
      <div className="mb-3 flex items-center justify-between gap-3 whitespace-nowrap text-xs text-muted-foreground">
        <span className="truncate font-medium">Загрузка по часам</span>
        <span className="flex shrink-0 items-center gap-1.5" aria-hidden>
          <i className={cn("inline-block size-2 rounded-[2px]", PHASE_BAR.past)} />
          было
          <i className={cn("ml-1.5 inline-block size-2 rounded-[2px]", PHASE_BAR.ahead)} />
          по резервам
        </span>
      </div>
      <div role="img" aria-label={summary} className="flex min-h-[72px] flex-1 items-stretch gap-1">
        {bars.map((b, i) => (
          <div
            key={b.hourMin}
            className="flex min-w-0 flex-1 flex-col items-center gap-1"
            data-tip={`${formatClock(b.hourMin)}: занято ${percent(b.share)} %`}
          >
            <div className="flex w-full flex-1 items-end">
              <i
                className={cn(
                  "chart-bar-grow-y block w-full rounded-b-[1px] rounded-t-[3px] transition-[height,background-color] duration-500 ease-[var(--ease-soft)]",
                  PHASE_BAR[b.phase],
                )}
                style={{ height: `${Math.max(4, b.share * 100)}%`, animationDelay: `${i * 40}ms` }}
              />
            </div>
            <span
              className={cn(
                "text-xs leading-none tabular-nums",
                b.phase === "now" ? "font-medium text-brand" : "text-muted-foreground",
              )}
            >
              {formatClock(b.hourMin).slice(0, 2)}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
