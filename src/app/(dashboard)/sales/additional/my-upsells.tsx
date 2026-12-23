"use client";

import { useEffect, useState } from "react";
import { HandCoins } from "lucide-react";

import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { AnimatedMoney } from "@/components/shared/animated-money";
import { Metric, MetricStrip } from "@/components/shared/metric-strip";
import { Money } from "@/components/shared/money";
import { MonthPicker } from "@/components/shared/month-picker";
import { PageFrame } from "@/components/shared/page-frame";
import { PeriodStepper } from "@/components/shared/period-stepper";
import { TablePageHeader } from "@/components/shared/table/table-page-header";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { unwrapAction } from "@/lib/actions/result";
import { formatDateCell } from "@/lib/format/date";
import { countRu, pluralRu } from "@/lib/format/plural";
import type { MyUpsellsSummary } from "@/lib/sales/my-upsells";
import { loadMyUpsells } from "./actions";

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}

/**
 * «Свои допродажи» — экран сотрудника без права на смены: только своя прибавка
 * за допродажи по дням месяца и итог. Ни выручки, ни рейтинга, ни чужих сумм.
 * Месяц — состоянием экрана, данные — серверным действием (адрес не пишем).
 */
export function MyUpsells({ initial, currentMonth }: { initial: { month: string } & MyUpsellsSummary; currentMonth: string }) {
  const [month, setMonth] = useState(initial.month);
  const [data, setData] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const loading = data.month !== month && !error;

  useEffect(() => {
    if (data.month === month) return;
    let cancelled = false;
    setError(null);
    loadMyUpsells(month)
      .then(unwrapAction)
      .then((next) => {
        if (!cancelled) setData(next);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Не удалось загрузить допродажи");
      });
    return () => {
      cancelled = true;
    };
  }, [month, data.month]);

  const known = data.days.length - data.unknownDays;

  return (
    <PageFrame className="flex min-w-0 flex-col gap-4">
      <Breadcrumbs items={[{ label: "Продажи" }, { label: "Допродажи" }]} />
      <TablePageHeader
        title="Мои допродажи"
        period={
          <>
            <PeriodStepper
              previous="Предыдущий месяц"
              next="Следующий месяц"
              previousDisabled={month <= "2026-10"}
              nextDisabled={month >= currentMonth}
              onPrevious={() => setMonth((m) => shiftMonth(m, -1))}
              onNext={() => setMonth((m) => shiftMonth(m, 1))}
            >
              <MonthPicker
                variant="period"
                prefix=""
                ariaLabel="Месяц допродаж"
                value={`${month}-01`}
                min="2026-10-01"
                max={`${currentMonth}-01`}
                onChange={(v) => setMonth(v.slice(0, 7))}
              />
            </PeriodStepper>
            {month !== currentMonth ? (
              <Button variant="ghost" className="max-sm:hidden" size="sm" onClick={() => setMonth(currentMonth)}>
                Сегодня
              </Button>
            ) : null}
          </>
        }
      />

      {error ? (
        <EmptyState
          icon={HandCoins}
          title="Не удалось загрузить допродажи"
          description={error}
          action={
            <Button variant="outline" onClick={() => setData((d) => ({ ...d, month: "" }))}>
              Повторить
            </Button>
          }
        />
      ) : loading ? (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-[104px] rounded-[14px]" />
          <Skeleton className="h-48 rounded-[14px]" />
        </div>
      ) : data.days.length === 0 ? (
        <EmptyState
          icon={HandCoins}
          title="В этом месяце прибавки за допродажи нет"
          description="Прибавка появляется, когда допродажи смены посчитаны в зарплате"
        />
      ) : (
        <>
          <MetricStrip label="Прибавка за допродажи">
            <Metric
              primary
              label="Прибавка за допродажи"
              value={known === 0 ? "не посчитано" : <AnimatedMoney value={data.total} />}
              hint={
                known === 0
                  ? `${countRu(data.unknownDays, "день", "дня", "дней")} ${pluralRu(data.unknownDays, "ждёт", "ждут", "ждут")} расчёта`
                  : data.unknownDays > 0
                  ? `${countRu(known, "день", "дня", "дней")} посчитано, ${countRu(data.unknownDays, "день", "дня", "дней")} ещё нет`
                  : `За ${countRu(known, "день", "дня", "дней")}`
              }
            />
          </MetricStrip>
          <section className="rounded-[14px] border bg-card">
            <ul className="divide-y">
              {data.days.map((d) => (
                <li key={d.date} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                  <span className="tabular-nums">{formatDateCell(d.date, undefined, { weekday: true }) ?? d.date}</span>
                  {d.amount === null ? (
                    <span className="text-muted-foreground">не посчитано</span>
                  ) : (
                    <Money value={d.amount} className="font-medium tabular-nums" />
                  )}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </PageFrame>
  );
}
