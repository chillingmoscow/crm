"use client";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { SegmentSwitch } from "@/components/shared/segment-switch";
import { formatRub } from "@/components/shared/money";
import { unwrapAction } from "@/lib/actions/result";
import { formatDayMonth } from "@/lib/format/date";
import { docNumber } from "@/lib/format/number";
import { salesErrorText } from "@/lib/sales/errors";
import type { CashMovement } from "@/lib/sales/cash-movements";
import type { CashControlReport } from "@/lib/sales/cash-control";
import type { NativeFinanceKind } from "@/lib/finance/native-plan";
import { type SalesEvent } from "@/lib/sales/types";
import { TimelineSkeleton } from "../../_components/section-skeleton";
import { loadCashHistory, type CashHistoryEntry } from "../cash-control-actions";
import { loadMovementHistory, type MovementHistoryEntry } from "../cash-movement-actions";
import {
  loadFinanceExecutionDay,
  type FinanceExecutionRun,
} from "../native-finance-actions";
import { eventChangeLines, eventTitle } from "./day-metrics";

type Source = "metrics" | "cash" | "movements" | "finance";
const sourceLabels: Record<Source, string> = {
  metrics: "Показатели",
  cash: "Касса",
  movements: "Инкассации",
  finance: "Проведение",
};
type Item = {
  id: string;
  source: Source;
  at: string;
  title: ReactNode;
  lines: ReactNode[];
  meta?: string;
};
/** Страница одного источника: строки, есть ли ещё, ошибка. */
type Page<T> = { rows: T[]; more: boolean; error: string | null; loaded: boolean; allowed: boolean };
const emptyPage = <T,>(): Page<T> => ({ rows: [], more: false, error: null, loaded: false, allowed: true });

const money = (cents: number | null) =>
  formatRub(cents === null ? null : cents / 100, { fraction: "auto" });
const kindLabel = (kind: NativeFinanceKind) =>
  kind === "settlement"
    ? "Проведены поступления и личное потребление"
    : "Проведены инкассации, такси и чаевые";
const runStates: Record<string, { label: string; tone: StatusTone }> = {
  committed: { label: "Проведено", tone: "success" },
  done: { label: "Проведено", tone: "success" },
  pending: { label: "Ожидает", tone: "neutral" },
  running: { label: "Проводим", tone: "info" },
  review: { label: "Проверить", tone: "warning" },
  error: { label: "Ошибка", tone: "danger" },
};

function movementName(m: CashMovement) {
  return m.comment || (m.type === "cashIn" ? "внесение" : "изъятие");
}
function movementAmount(m: CashMovement) {
  return formatRub((m.type === "cashIn" ? 1 : -1) * (m.amountCents / 100), {
    fraction: "auto",
  });
}

/** Что изменилось между версиями кассовых операций (старшая — `older`). */
function movementLines(entry: MovementHistoryEntry, older?: MovementHistoryEntry) {
  if (!entry.items.length) return ["Кассовых операций не было"];
  if (!older)
    return entry.items.map((m) => `${docNumber(m.id)}: ${movementName(m)}, ${movementAmount(m)}`);
  const before = new Map(older.items.map((m) => [m.id, m]));
  const now = new Set(entry.items.map((m) => m.id));
  const lines: string[] = [];
  for (const m of entry.items) {
    const was = before.get(m.id);
    if (!was) lines.push(`Новая операция ${docNumber(m.id)}: ${movementName(m)}, ${movementAmount(m)}`);
    else if (was.amountCents !== m.amountCents || was.type !== m.type || was.comment !== m.comment)
      lines.push(`Изменена операция ${docNumber(m.id)}: ${movementAmount(was)} → ${movementAmount(m)}`);
  }
  for (const m of older.items)
    if (!now.has(m.id)) lines.push(`Пропала операция ${docNumber(m.id)}: ${movementName(m)}`);
  return lines.length ? lines : ["Операции перечитаны, изменений нет"];
}

function reportLine(r: CashControlReport) {
  const open = `Открытие: расчёт ${money(r.openExpected)}, у кассира ${money(r.openDeclared)}`;
  const close =
    r.status === "CLOSED"
      ? `. Закрытие: расчёт ${money(r.closeExpected)}, у кассира ${money(r.closeDeclared)}`
      : "";
  return `${r.terminal}, смена ${docNumber(r.shiftNumber ?? r.id)}. ${open}${close}`;
}

/**
 * Вкладка «История»: одна лента изменений смены по дням — показатели, касса,
 * инкассации и проведение в финансах. Чипы оставляют один источник. Источники
 * листаются страницами; лента показывает события до самого позднего края
 * загруженных страниц, чтобы порядок не прерывался.
 */
export function DayHistory({
  venueId,
  date,
  timezone,
  events,
  eventsError,
}: {
  venueId: string;
  date: string;
  timezone: string;
  events: SalesEvent[] | null;
  eventsError: string | null;
}) {
  const [filter, setFilter] = useState<"all" | Source>("all");
  const [cash, setCash] = useState<Page<CashHistoryEntry>>(emptyPage);
  const [movements, setMovements] = useState<Page<MovementHistoryEntry>>(emptyPage);
  const [finance, setFinance] = useState<Page<FinanceExecutionRun>>(emptyPage);
  const [busy, setBusy] = useState(false);

  const loadCash = useCallback(
    async (before?: number) => {
      try {
        const d = unwrapAction(await loadCashHistory(venueId, date, before));
        setCash((old) => ({
          rows: before ? [...old.rows, ...(d?.rows ?? [])] : (d?.rows ?? []),
          more: d?.more ?? false,
          error: null,
          loaded: true,
          allowed: d !== null,
        }));
      } catch {
        setCash((old) => ({ ...old, loaded: true, error: "Не удалось загрузить историю кассы" }));
      }
    },
    [venueId, date],
  );
  const loadMovements = useCallback(
    async (before?: number) => {
      try {
        const d = await loadMovementHistory(venueId, date, before);
        setMovements((old) => ({
          rows: before ? [...old.rows, ...(d?.rows ?? [])] : (d?.rows ?? []),
          more: d?.more ?? false,
          error: null,
          loaded: true,
          allowed: d !== null,
        }));
      } catch {
        setMovements((old) => ({ ...old, loaded: true, error: "Не удалось загрузить историю инкассаций" }));
      }
    },
    [venueId, date],
  );
  const loadFinance = useCallback(
    async (before?: string) => {
      try {
        const d = unwrapAction(await loadFinanceExecutionDay(venueId, date, before));
        setFinance((old) => ({
          rows: before ? [...old.rows, ...(d?.runs ?? [])] : (d?.runs ?? []),
          more: d?.more ?? false,
          error: null,
          loaded: true,
          allowed: d !== null,
        }));
      } catch (e) {
        setFinance((old) => ({
          ...old,
          loaded: true,
          error: salesErrorText(e instanceof Error ? e.message : null, "Не удалось загрузить историю проведения"),
        }));
      }
    },
    [venueId, date],
  );
  useEffect(() => {
    void loadCash();
    void loadMovements();
    void loadFinance();
  }, [loadCash, loadMovements, loadFinance]);

  const items = useMemo(() => {
    const all: Item[] = [];
    for (const e of events ?? []) {
      const complete = (e.changes as { complete?: boolean }).complete;
      const byPerson = e.kind === "adjustment" || e.kind === "exclusion";
      all.push({
        id: `m:${e.id}`,
        source: "metrics",
        at: e.created_at,
        title:
          byPerson
            ? eventTitle(e)
            : e.kind === "import"
              ? "Смена перенесена из прежнего учёта"
              : complete
                ? "Показатели обновлены из Quick Resto, смена завершена"
                : "Промежуточное обновление из Quick Resto",
        lines: [
          ...(byPerson ? eventChangeLines(e) : []),
          ...(e.reason && byPerson ? [`«${e.reason}»`] : []),
        ],
        meta: byPerson ? e.actor_name || "Сотрудник" : "автоматически",
      });
    }
    cash.rows.forEach((entry, i) => {
      const older = cash.rows[i + 1];
      all.push({
        id: `c:${entry.id}`,
        source: "cash",
        at: entry.created_at,
        title: older || entry.version > 1 ? "Кассовые отчёты перечитаны" : "Прочитаны кассовые отчёты",
        lines: entry.reports.length
          ? entry.reports.map(reportLine)
          : ["Кассовых смен не было"],
        meta: entry.actor_name,
      });
    });
    movements.rows.forEach((entry, i) => {
      all.push({
        id: `i:${entry.id}`,
        source: "movements",
        at: entry.created_at,
        title: entry.version > 1 ? "Кассовые операции перечитаны" : "Загружены кассовые операции",
        lines: movementLines(entry, movements.rows[i + 1]),
        meta: entry.actor_name,
      });
    });
    for (const r of finance.rows) {
      const s = runStates[r.state] ?? runStates.review;
      all.push({
        id: `f:${r.id}`,
        source: "finance",
        at: r.created_at,
        title: (
          <span className="inline-flex flex-wrap items-center gap-2">
            {kindLabel(r.kind)}
            <StatusBadge tone={s.tone}>{s.label}</StatusBadge>
          </span>
        ),
        lines: [
          `Создано: ${r.created_count}, исправлено: ${r.corrected_count}, связано: ${r.linked_count}, отменено: ${r.cancelled_count}`,
          ...(r.message ? [salesErrorText(r.message, "Не удалось провести операции. Нужна проверка")] : []),
        ],
        meta: "автоматически",
      });
    }
    return all.sort((a, b) => b.at.localeCompare(a.at));
  }, [events, cash.rows, movements.rows, finance.rows]);

  const pages: Partial<Record<Source, Page<{ created_at: string }>>> = {
    cash,
    movements,
    finance,
  };
  const visibleSources = (Object.keys(sourceLabels) as Source[]).filter((s) =>
    s === "metrics" ? true : pages[s]!.allowed || !!pages[s]!.error,
  );
  const inFilter = (s: Source) => filter === "all" || filter === s;
  // Край ленты: позже него события всех источников уже загружены.
  const edge = (Object.entries(pages) as [Source, Page<{ created_at: string }>][])
    .filter(([s, p]) => inFilter(s) && p.more && p.rows.length)
    .map(([, p]) => p.rows[p.rows.length - 1].created_at)
    .sort()
    .at(-1);
  const shown = items.filter((i) => inFilter(i.source) && (!edge || i.at >= edge));
  const hasMore = (Object.entries(pages) as [Source, Page<{ created_at: string }>][]).some(
    ([s, p]) => inFilter(s) && p.more,
  );
  const loading =
    events === null || !cash.loaded || !movements.loaded || !finance.loaded;
  const errors = [
    inFilter("metrics") ? eventsError : null,
    inFilter("cash") ? cash.error : null,
    inFilter("movements") ? movements.error : null,
    inFilter("finance") ? finance.error : null,
  ].filter(Boolean);

  const more = async () => {
    setBusy(true);
    try {
      await Promise.all([
        inFilter("cash") && cash.more && cash.rows.length
          ? loadCash(cash.rows[cash.rows.length - 1].version)
          : null,
        inFilter("movements") && movements.more && movements.rows.length
          ? loadMovements(movements.rows[movements.rows.length - 1].version)
          : null,
        inFilter("finance") && finance.more && finance.rows.length
          ? loadFinance(finance.rows[finance.rows.length - 1].id)
          : null,
      ]);
    } finally {
      setBusy(false);
    }
  };

  const dayOf = (iso: string) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  const time = (iso: string) =>
    new Intl.DateTimeFormat("ru-RU", { timeZone: timezone, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  const groups: { day: string; items: Item[] }[] = [];
  for (const item of shown) {
    const day = dayOf(item.at);
    const last = groups.at(-1);
    if (last?.day === day) last.items.push(item);
    else groups.push({ day, items: [item] });
  }

  return (
    <section className="space-y-5" aria-label="История смены">
      {visibleSources.length > 1 && (
        <SegmentSwitch
          ariaLabel="Что показать"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: "Всё" },
            ...visibleSources.map((s) => ({ value: s, label: sourceLabels[s] })),
          ]}
        />
      )}
      <div className="space-y-6 rounded-[14px] border bg-card p-5">
        {errors.map((e) => (
          <p key={e} role="alert" className="text-sm text-destructive">
            {e}
          </p>
        ))}
        {loading && !shown.length ? (
          <TimelineSkeleton label="Загружаем историю" />
        ) : !shown.length ? (
          <p className="text-sm text-muted-foreground">Изменений пока нет</p>
        ) : (
          groups.map((g) => (
            <div key={g.day} className="space-y-3">
              <h2 className="text-base font-semibold">{formatDayMonth(g.day)}</h2>
              <ol className="divide-y">
                {g.items.map((item) => (
                  <li
                    key={item.id}
                    className="grid grid-cols-[3rem_minmax(0,1fr)] gap-x-3 gap-y-1 py-3 text-sm sm:grid-cols-[3rem_7.5rem_minmax(0,1fr)]"
                  >
                    <span className="pt-0.5 tabular-nums text-muted-foreground">{time(item.at)}</span>
                    <span className="hidden sm:block">
                      <StatusBadge tone="neutral">{sourceLabels[item.source]}</StatusBadge>
                    </span>
                    <div className="col-start-2 min-w-0 space-y-0.5 sm:col-start-3">
                      <p className="break-words font-medium">{item.title}</p>
                      {item.lines.map((line, i) => (
                        <p key={i} className="break-words text-muted-foreground">
                          {line}
                        </p>
                      ))}
                      {item.meta && (
                        <p className="text-[13px] text-muted-foreground">
                          <span className="sm:hidden">{sourceLabels[item.source]} · </span>
                          {item.meta}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          ))
        )}
        {hasMore && (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void more()}>
            {busy ? "Загружаем…" : "Показать ещё"}
          </Button>
        )}
      </div>
    </section>
  );
}
