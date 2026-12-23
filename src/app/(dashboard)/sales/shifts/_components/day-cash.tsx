"use client";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { Money, formatRub } from "@/components/shared/money";
import { Metric, MetricStrip } from "@/components/shared/metric-strip";
import { formatDateCell, formatDayMonthTime } from "@/lib/format/date";
import { docNumber } from "@/lib/format/number";
import { countRu } from "@/lib/format/plural";
import { salesErrorText } from "@/lib/sales/errors";
import { cn } from "@/lib/utils";
import type { NativeFinanceKind } from "@/lib/finance/native-plan";
import { SectionRowsSkeleton } from "../../_components/section-skeleton";
import {
  cashSummary,
  financeSummary,
  movementsSummary,
  settlementSummary,
  toneText,
  type CheckSummary,
  type DayChecks,
} from "./day-checks";
import { CardSection, CardTable } from "@/components/shared/card-table";

const settlementStates: Record<string, { label: string; tone: StatusTone }> = {
  matched: { label: "Совпадает", tone: "success" },
  changed: { label: "Сумма отличается", tone: "warning" },
  review: { label: "Нужна проверка", tone: "warning" },
  missing: { label: "Нет операции", tone: "warning" },
  cancelled: { label: "Отменено вручную", tone: "neutral" },
};
const cashStates: Record<string, { label: string; tone: StatusTone }> = {
  unknown: { label: "Нет данных", tone: "neutral" },
  matched: { label: "Совпадает", tone: "success" },
  tolerated: { label: "В пределах порога", tone: "success" },
  shortage: { label: "Недостача", tone: "danger" },
  overage: { label: "Излишек", tone: "warning" },
};
const financeStates: Record<string, { label: string; tone: StatusTone }> = {
  review: { label: "Проверить", tone: "warning" },
  error: { label: "Ошибка", tone: "danger" },
};
const kindLabel = (kind: NativeFinanceKind) =>
  kind === "settlement"
    ? "Поступления и личное потребление"
    : "Инкассации, такси и чаевые";
const rub = (cents: number | null) => (cents === null ? null : cents / 100);

function SummaryValue({ summary }: { summary: NonNullable<CheckSummary> }) {
  return (
    <span className={cn("text-xl font-semibold", toneText[summary.tone])}>
      {summary.loading ? <span aria-label="Загружаем" role="status" className="block h-7 w-28 animate-pulse rounded-md bg-muted" /> : summary.label}
    </span>
  );
}

/** Строка-предупреждение сверки: ошибка красным, ход проверки — серым. */
function Notice({ tone = "muted", children }: { tone?: "danger" | "muted" | "warning"; children: React.ReactNode }) {
  return (
    <p
      role={tone === "danger" ? "alert" : tone === "muted" ? "status" : undefined}
      className={cn(
        "px-5 pb-4 text-sm",
        tone === "danger"
          ? "text-destructive"
          : tone === "warning"
            ? "text-amber-700 dark:text-amber-400"
            : "text-muted-foreground",
      )}
    >
      {children}
    </p>
  );
}

const settingsLink = (venueId: string) => (
  <Link className="text-brand transition-colors hover:text-brand/80" href={`/sales/settings?venue=${venueId}`}>
    настройках продаж
  </Link>
);

/** Кнопка «Сверить всё» для шапки экрана смены. */
export function CheckAllButton({ checks }: { checks: DayChecks }) {
  if (!checks.canCheck) return null;
  return (
    <Button
      variant="outline"
      disabled={checks.checking}
      onClick={async () => {
        const r = await checks.checkAll();
        if (r.ok) toast.success("Сверка запущена");
        else toast.error(r.message);
      }}
    >
      {checks.checking ? "Сверяем…" : "Сверить всё"}
    </Button>
  );
}

/** Вкладка «Касса»: итоги четырёх сверок и их таблицы. */
export function DayCash({
  checks,
  venueId,
  timezone,
}: {
  checks: DayChecks;
  venueId: string;
  timezone: string;
}) {
  const summaries = [
    { label: "Поступления", summary: settlementSummary(checks) },
    { label: "Касса", summary: cashSummary(checks) },
    { label: "Инкассации и внесения", summary: movementsSummary(checks) },
    { label: "Проведение в финансах", summary: financeSummary(checks) },
  ].filter((s): s is { label: string; summary: NonNullable<CheckSummary> } => !!s.summary);
  const allLoaded =
    checks.settlement.loaded &&
    checks.cash.loaded &&
    checks.movements.loaded &&
    checks.finance.loaded;
  if (allLoaded && !summaries.length)
    return (
      <p className="rounded-[14px] border bg-card p-5 text-sm text-muted-foreground">
        Сверки кассы видны с правом просмотра финансовых операций
      </p>
    );
  return (
    <div className="space-y-5">
      {!!summaries.length && (
        <MetricStrip label="Итоги сверок дня">
          {summaries.map((s) => (
            <Metric
              key={s.label}
              label={s.label}
              value={<SummaryValue summary={s.summary} />}
              hint={s.summary.hint}
            />
          ))}
        </MetricStrip>
      )}
      <CashTerminals checks={checks} />
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Settlement checks={checks} venueId={venueId} />
        <Movements checks={checks} venueId={venueId} timezone={timezone} />
      </div>
      <FinanceIssues checks={checks} />
    </div>
  );
}

function CashTerminals({ checks }: { checks: DayChecks }) {
  const { loaded, data, error } = checks.cash;
  if (loaded && !data && !error) return null;
  const pending = data?.job?.state === "pending" || data?.job?.state === "running";
  const problem = error ?? salesErrorText(data?.job?.error) ?? data?.problem ?? null;
  const rows = (data?.reports ?? []).flatMap((report) => {
    const results = data!.results.filter((r) => r.reportId === report.id);
    return results.map((row, i) => ({ report, row, first: i === 0, span: results.length }));
  });
  return (
    <CardSection
      title="Касса по терминалам"
      flush
      meta={
        data?.checkedAt
          ? `проверено ${formatDayMonthTime(data.checkedAt)}, допустимо ±${formatRub(data.rules.thresholdCents / 100)}`
          : undefined
      }
    >
      {!loaded ? (
        <div className="px-5 pb-5">
          <SectionRowsSkeleton label="Загружаем контроль кассы" rows={2} />
        </div>
      ) : (
        <>
          {problem && <Notice tone="danger">{problem}</Notice>}
          {pending && (
            <Notice>
              {data?.job?.phase === "verify"
                ? "Повторно проверяем кассовые отчёты"
                : "Загружаем кассовые отчёты"}
              . Сохранённый результат останется до завершения
            </Notice>
          )}
          {data && !data.checkedAt && !pending && (
            <Notice>Кассовые отчёты за этот день ещё не проверены</Notice>
          )}
          {data?.checkedAt && !data.reports.length && (
            <Notice>Кассовых смен за этот рабочий день нет</Notice>
          )}
          {!!rows.length && (
            <CardTable
              label="Касса по терминалам"
              rows={rows}
              rowKey={(r) => r.row.key}
              columns={[
                {
                  key: "terminal",
                  label: "Терминал и кассир",
                  title: true,
                  rowSpan: (r) => (r.first ? r.span : 0),
                  cell: (r) =>
                    r.first ? (
                      <div className="min-w-0">
                        <p className="font-medium">{r.report.terminal}</p>
                        <p className="text-[13px] text-muted-foreground">
                          Смена {docNumber(r.report.shiftNumber ?? r.report.id)}
                        </p>
                        {r.report.cashier && r.report.cashier !== "Не указан" && (
                          <p className="break-words text-[13px] text-muted-foreground">
                            Кассир: {r.report.cashier}
                          </p>
                        )}
                        {r.report.incomplete && (
                          <p className="text-[13px] text-amber-700 dark:text-amber-400">
                            Кассовый отчёт неполный
                          </p>
                        )}
                      </div>
                    ) : null,
                },
                {
                  key: "kind",
                  label: "Этап",
                  cell: (r) => (
                    <span className="text-muted-foreground">
                      {r.row.kind === "open" ? "Открытие" : "Закрытие"}
                    </span>
                  ),
                },
                {
                  key: "expected",
                  label: "Расчёт",
                  numeric: true,
                  cell: (r) => <Money value={rub(r.row.expected)} fraction="auto" />,
                },
                {
                  key: "declared",
                  label: "У кассира",
                  numeric: true,
                  cell: (r) => <Money value={rub(r.row.declared)} fraction="auto" />,
                },
                {
                  key: "diff",
                  label: "Разница",
                  numeric: true,
                  cell: (r) =>
                    r.row.diff === null ? (
                      <Money value={null} />
                    ) : r.row.diff === 0 ? (
                      <span className="text-muted-foreground">0</span>
                    ) : (
                      <Money signed value={rub(r.row.diff)} fraction="auto" />
                    ),
                },
                {
                  key: "state",
                  label: "Итог",
                  cell: (r) => {
                    const s = cashStates[r.row.state] ?? cashStates.unknown;
                    return <StatusBadge tone={s.tone}>{s.label}</StatusBadge>;
                  },
                },
              ]}
            />
          )}
        </>
      )}
    </CardSection>
  );
}

function Settlement({ checks, venueId }: { checks: DayChecks; venueId: string }) {
  const { loaded, data, error } = checks.settlement;
  if (loaded && !data && !error) return null;
  const job = data?.job;
  const pending = job?.state === "pending" || job?.state === "running";
  const problem = error ?? salesErrorText(job?.error) ?? data?.problem ?? null;
  return (
    <CardSection
      title="Поступления по счетам"
      flush
      meta={data?.checkedAt ? `проверено ${formatDayMonthTime(data.checkedAt)}` : undefined}
    >
      {!loaded ? (
        <div className="px-5 pb-5">
          <SectionRowsSkeleton label="Загружаем поступления по счетам" />
        </div>
      ) : (
        <>
          {problem && <Notice tone="danger">{problem}</Notice>}
          {pending && (
            <Notice>
              {job?.phase === "verify"
                ? "Проверяем полноту списка"
                : job?.phase === "orders"
                  ? "Загружаем список чеков"
                  : `${job?.pass === 2 ? "Повторная проверка" : "Проверяем чеки"}: ${Math.min(job?.cursor ?? 0, job?.total ?? 0)} из ${job?.total ?? 0}`}
            </Notice>
          )}
          {data && !data.configured && (
            <Notice>Чтобы сверять поступления, выберите счета, статьи и комиссии в {settingsLink(venueId)}</Notice>
          )}
          {data?.configured && !data.checkedAt && !pending && (
            <Notice>Поступления за этот день ещё не сверены</Notice>
          )}
          {!!data?.rows.length && (
            <CardTable
              label="Поступления по счетам"
              rows={data.rows}
              rowKey={(r) => r.key}
              columns={[
                {
                  key: "bank",
                  label: "Счёт",
                  title: true,
                  cell: (r) => (
                    <div className="min-w-0">
                      <p className="break-words">{r.bank}</p>
                      <p className="break-words text-[13px] text-muted-foreground">{r.label}</p>
                    </div>
                  ),
                },
                {
                  key: "amount",
                  label: "Сумма",
                  numeric: true,
                  cell: (r) => <Money value={r.amount} fraction="auto" />,
                },
                {
                  key: "state",
                  label: "Итог",
                  numeric: true,
                  cell: (r) => {
                    const s = settlementStates[r.state] ?? settlementStates.review;
                    return <StatusBadge tone={s.tone}>{s.label}</StatusBadge>;
                  },
                },
              ]}
            />
          )}
          {(!!data?.extraCount || !!data?.excludedAmount) && (
            <div className="space-y-1 border-t px-5 py-3 text-[13px] text-muted-foreground">
              {!!data?.extraCount && (
                <p className="text-amber-700 dark:text-amber-400">
                  Лишних операций для проверки: {data.extraCount}
                </p>
              )}
              {!!data?.excludedAmount && (
                <p>
                  Бонусами и без поступления: <Money value={data.excludedAmount} fraction="auto" />
                </p>
              )}
            </div>
          )}
        </>
      )}
    </CardSection>
  );
}

function Movements({
  checks,
  venueId,
  timezone,
}: {
  checks: DayChecks;
  venueId: string;
  timezone: string;
}) {
  const { loaded, data, error } = checks.movements;
  if (loaded && !data && !error) return null;
  const pending = data?.job?.state === "pending" || data?.job?.state === "running";
  const problem = error ?? salesErrorText(data?.job?.error) ?? data?.problem ?? null;
  const time = (iso: string) =>
    new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: timezone }).format(new Date(iso));
  const outside = data?.job?.outside ?? [];
  return (
    <CardSection
      title="Инкассации и внесения"
      flush
      meta={data?.checkedAt ? `проверено ${formatDayMonthTime(data.checkedAt)}` : undefined}
    >
      {!loaded ? (
        <div className="px-5 pb-5">
          <SectionRowsSkeleton label="Загружаем инкассации и внесения" />
        </div>
      ) : (
        <>
          {problem && <Notice tone="danger">{problem}</Notice>}
          {pending && (
            <Notice>
              {data?.job?.phase === "verify"
                ? "Повторно проверяем полный список операций"
                : "Загружаем операции с учётом поздних выгрузок"}
            </Notice>
          )}
          {data && !data.configured && !!data.items.length && (
            <Notice>Чтобы сверять проводки, выберите счета и статьи в {settingsLink(venueId)}</Notice>
          )}
          {data && !data.checkedAt && !pending && <Notice>Кассовые операции ещё не загружены</Notice>}
          {data?.checkedAt && !data.items.length && <Notice>Кассовых операций за этот день нет</Notice>}
          {!!data?.items.length && (
            <CardTable
              label="Инкассации и внесения"
              rows={data.items}
              rowKey={(r) => String(r.id)}
              columns={[
                {
                  key: "name",
                  label: "Операция",
                  title: true,
                  cell: (row) => {
                    const review = data.review.find((r) => r.sourceId === row.id);
                    return (
                      <div className="min-w-0">
                        <p className="break-words">
                          {row.comment || (row.type === "cashIn" ? "Внесение" : "Изъятие")}
                        </p>
                        <p className="text-[13px] text-muted-foreground">
                          {docNumber(row.id)}, {time(row.occurredAt)}
                        </p>
                        {review && (
                          <p className="text-[13px] text-amber-700 dark:text-amber-400">{review.message}</p>
                        )}
                      </div>
                    );
                  },
                },
                {
                  key: "amount",
                  label: "Сумма",
                  numeric: true,
                  cell: (row) => (
                    <Money
                      value={(row.type === "cashIn" ? 1 : -1) * (row.amountCents / 100)}
                      fraction="auto"
                    />
                  ),
                },
                {
                  key: "state",
                  label: "Итог",
                  numeric: true,
                  cell: (row) => {
                    const own = data.rows.filter((r) => r.plan.sourceIds.includes(row.id));
                    if (!own.length) return data.configured ? <Money value={null} /> : null;
                    const worst =
                      own.find((r) => r.state === "conflict") ??
                      own.find((r) => r.state !== "matched") ??
                      own[0];
                    return (
                      <StatusBadge
                        tone={worst.state === "matched" ? "success" : worst.state === "conflict" ? "danger" : "warning"}
                        tip={
                          own.length > 1 || worst.state === "conflict"
                            ? own
                                .map((r) => `${r.plan.label}${r.state === "conflict" ? `: ${r.problems.join("; ")}` : ""}`)
                                .join(". ")
                            : undefined
                        }
                      >
                        {worst.state === "matched"
                          ? "Совпадает"
                          : worst.state === "conflict"
                            ? "Требует сверки"
                            : "Нет операции"}
                      </StatusBadge>
                    );
                  },
                },
              ]}
            />
          )}
          {data?.checkedAt && (
            <div className="border-t px-5 py-3 text-[13px] text-muted-foreground">
              {outside.length ? (
                <div className="space-y-1 text-amber-700 dark:text-amber-400">
                  <p>
                    {countRu(outside.length, "поздняя операция", "поздние операции", "поздних операций")} других дней. Для полной сверки откройте их день
                  </p>
                  <ul className="flex flex-wrap gap-x-3 gap-y-1">
                    {outside.map((o) => (
                      <li key={o.id}>
                        <Link
                          className="text-brand transition-colors hover:text-brand/80"
                          href={`/sales/shifts?day=${o.date}&tab=cash`}
                        >
                          {formatDateCell(o.date)}, {docNumber(o.id)}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                "Поздних операций других дней нет"
              )}
            </div>
          )}
        </>
      )}
    </CardSection>
  );
}

/** Проведение, которое остановилось на проверке: причина и повтор. */
function FinanceIssues({ checks }: { checks: DayChecks }) {
  const [busy, setBusy] = useState(false);
  const jobs = (checks.finance.data?.jobs ?? []).filter(
    (j) => j.state === "review" || j.state === "error",
  );
  if (!jobs.length && !checks.finance.error) return null;
  return (
    <CardSection title="Проведение в финансах">
      {checks.finance.error && (
        <p role="alert" className="text-sm text-destructive">
          {checks.finance.error}
        </p>
      )}
      <ul className="divide-y">
        {jobs.map((j) => {
          const s = financeStates[j.state];
          return (
            <li key={j.kind} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
              <div className="min-w-0 space-y-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  {kindLabel(j.kind)}
                  <StatusBadge tone={s.tone}>{s.label}</StatusBadge>
                </p>
                {j.message && (
                  <p className="text-[13px] text-muted-foreground">
                    {salesErrorText(j.message, "Не удалось провести операции. Нужна проверка")}
                  </p>
                )}
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={busy || checks.busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await checks.retryFinance(j.kind);
                    toast.success("Проведение запущено повторно");
                  } catch (e) {
                    toast.error(
                      salesErrorText(
                        e instanceof Error ? e.message : null,
                        "Не удалось повторить проведение",
                      ),
                    );
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Повторить после проверки
              </Button>
            </li>
          );
        })}
      </ul>
    </CardSection>
  );
}
