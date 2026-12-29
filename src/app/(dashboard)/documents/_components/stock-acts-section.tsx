"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ClipboardList, Plus } from "lucide-react";
import { useSearchParams } from "next/navigation";

import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { MonthPicker } from "@/components/shared/month-picker";
import { PageFrame } from "@/components/shared/page-frame";
import { PeriodStepper } from "@/components/shared/period-stepper";
import { MyActs } from "@/components/shared/stock-acts/my-acts";
import { useStockActSheet } from "@/components/shared/stock-acts/act-sheet";
import { useBulkPost } from "@/components/shared/stock-acts/bulk-post";
import { TableConditions, TableControls, TableFilterChip, TablePageHeader, TableSortPicker } from "@/components/shared/table";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { useExitValue } from "@/hooks/use-exit-value";
import { unwrapAction, type ActionResult } from "@/lib/actions/result";
import { stockActsOldestDetail, stockActsTitle } from "@/lib/home/attention-text";
import type { StockActCard } from "@/lib/stock/acts/card";
import { ACT_SECTION, type ActFormSetup, type SheetKind } from "@/lib/stock/acts/form";
import { isActInProgress } from "@/lib/stock/acts/processing";
import { isPendingAct, zonedMonth, type PendingActs } from "@/lib/stock/acts/pending";
import { actsViewOptions, type ActsView } from "@/lib/stock/writeoff-acts";
import { cn } from "@/lib/utils";
import { loadMyStockActs } from "../writeoffs/acts-actions";
import { ActCard } from "../writeoffs/_components/act-card";
import { ActsTable, useActsTable } from "./acts-table";
import { useActsProgress } from "./use-acts-progress";
import { useMonthActs, type ActsLoadState, type InitialMonthActs } from "./use-month-acts";

type ActsResult = ActionResult<StockActCard[]>;

/** Акт можно оформить датой до года назад — на столько же листаем месяцы. */
const MONTHS_BACK = 12;
const NO_TARGETS = { departments: [], employees: [] };

function shiftMonth(month: string, delta: number): string {
  const d = new Date(`${month}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + delta);
  return `${d.toISOString().slice(0, 7)}-01`;
}

type SectionProps = {
  kind: SheetKind;
  venueId: string;
  setup?: ActFormSetup;
};

/** `?create=1` (быстрое действие в поиске) открывает форму один раз и убирается из адреса. */
export function useCreateRequest(canCreate: boolean, openNew: () => void) {
  const requested = useSearchParams().get("create") === "1";
  useEffect(() => {
    if (!requested) return;
    window.history.replaceState(null, "", window.location.pathname);
    if (canCreate) openNew();
  }, [requested, canCreate, openNew]);
}

/** Главная кнопка раздела: вид акта назван заголовком страницы. */
export function AddActButton({ onClick }: { onClick: () => void }) {
  return (
    <Button size="sm" onClick={onClick}>
      <Plus />
      <span className="sm:hidden">Добавить</span>
      <span className="hidden sm:inline">Добавить акт</span>
    </Button>
  );
}

/** Раздел того, кто только оформляет: свои акты за 30 дней, без фильтров и месяцев. */
export function MyActsSection({
  kind,
  venueId,
  timezone,
  setup,
  initial,
}: SectionProps & { timezone: string; initial: ActsResult }) {
  const section = ACT_SECTION[kind];
  const [acts, setActs] = useState<StockActCard[]>(initial.ok ? initial.data : []);
  const [state, setState] = useState<ActsLoadState>(
    initial.ok ? { kind: "ready" } : { kind: "error", message: initial.error },
  );
  // Ответ, который обогнал более новый запрос, отбрасывается.
  const request = useRef(0);
  const reload = useCallback(async () => {
    const own = ++request.current;
    setState((s) => (s.kind === "error" ? { kind: "loading" } : s));
    try {
      const next = unwrapAction(await loadMyStockActs(venueId, kind));
      if (own !== request.current) return;
      setActs(next);
      setState({ kind: "ready" });
    } catch (e) {
      if (own !== request.current) return;
      setState({ kind: "error", message: e instanceof Error ? e.message : "Не удалось загрузить акты" });
    }
  }, [venueId, kind]);
  const { openNew, openEdit, sheet } = useStockActSheet({ venueId, kind, initialSetup: setup, onSaved: reload });
  useCreateRequest(true, openNew);
  useActsProgress(acts, reload);

  return (
    <PageFrame className="space-y-4">
      <Breadcrumbs items={[{ label: "Документы" }, { label: section.title }]} />
      <TablePageHeader title={section.title} actions={<AddActButton onClick={openNew} />} />
      <section aria-labelledby="my-acts-title" className="space-y-4">
        <h2 id="my-acts-title" className="text-base font-semibold">
          Мои акты за 30 дней
        </h2>
        <MyActs
          kind={kind}
          timezone={timezone}
          acts={acts}
          state={state}
          onRetryLoad={() => void reload()}
          onEdit={openEdit}
          onChanged={reload}
        />
      </section>
      {sheet}
    </PageFrame>
  );
}

/** Раздел того, кто проводит: все акты месяца одним списком с фильтром. */
export function StockActsSection({
  kind,
  venueId,
  timezone,
  currentMonth,
  canCreate,
  initialActs,
  initialPending,
  setup,
}: SectionProps & {
  timezone: string;
  /** Первое число текущего месяца заведения. */
  currentMonth: string;
  canCreate: boolean;
  initialActs: InitialMonthActs;
  initialPending: PendingActs | null;
}) {
  const section = ACT_SECTION[kind];
  const params = useSearchParams();
  // `?view=pending` — кнопка «Провести» на главной: открываем месяц самого старого акта.
  const [start] = useState(() => {
    const view: ActsView = params.get("view") === "pending" ? "pending" : "all";
    const oldest = view === "pending" && initialPending?.oldestAt ? zonedMonth(initialPending.oldestAt, timezone) : null;
    return { view, month: oldest ?? currentMonth };
  });
  const [view, setView] = useState<ActsView>(start.view);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [month, setMonth] = useState(start.month);
  const { acts, me, state, pending, reload } = useMonthActs({
    venueId,
    kind,
    month,
    enabled: true,
    canPost: true,
    initial: initialActs,
    initialPending,
  });
  const { openNew, openEdit, sheet } = useStockActSheet({ venueId, kind, initialSetup: setup, onSaved: reload });
  useCreateRequest(canCreate, openNew);
  useActsProgress(acts, reload);

  const [openId, setOpenId] = useState<string | null>(null);
  const lists = useMemo(
    () => ({
      // Отклонённый акт — не документ: его видит только автор в «Моих».
      all: acts.filter((a) => a.status !== "rejected"),
      pending: acts.filter((a) => isPendingAct(a.status) && !isActInProgress(a)),
      mine: acts.filter((a) => a.author.id !== null && a.author.id === me),
    }),
    [acts, me],
  );
  const shown = lists[view];
  const list = useActsTable({ kind, venueId, acts: shown, timezone, onOpen: setOpenId, resetKey: `${month}:${view}` });
  const bulkPost = useBulkPost({ acts, timezone, onChanged: reload, onFinished: list.clearSelection });
  const openAct = acts.find((a) => a.id === openId) ?? null;
  const shownAct = useExitValue(openAct);
  const minMonth = shiftMonth(currentMonth, -MONTHS_BACK);
  const changeMonth = (next: string) => {
    setOpenId(null);
    setMonth(next);
  };
  const detail = pending ? stockActsOldestDetail(pending.oldestAt, new Date(), timezone, kind) : null;

  return (
    <PageFrame className={cn("space-y-4", list.selectedCount > 0 && "pb-28 md:pb-24")}>
      <Breadcrumbs items={[{ label: "Документы" }, { label: section.title }]} />
      <TablePageHeader
        title={section.title}
        period={
          <PeriodStepper
            previous="Предыдущий месяц"
            next="Следующий месяц"
            previousDisabled={month <= minMonth}
            nextDisabled={month >= currentMonth}
            onPrevious={() => changeMonth(shiftMonth(month, -1))}
            onNext={() => changeMonth(shiftMonth(month, 1))}
          >
            <MonthPicker
              variant="period"
              prefix=""
              ariaLabel="Месяц актов"
              value={month}
              min={minMonth}
              max={currentMonth}
              onChange={changeMonth}
            />
          </PeriodStepper>
        }
        actions={
          <TableControls
            primaryActions={canCreate ? <AddActButton onClick={openNew} /> : undefined}
            filters={{ active: view !== "all", onClick: () => setFiltersOpen((v) => !v) }}
            sort={{
              active: list.sorting.length > 0,
              content: (
                <TableSortPicker
                  sorting={list.sorting}
                  onChange={list.setSorting}
                  fields={list.sortFields}
                  labels={list.labels}
                />
              ),
            }}
          />
        }
      />
      <TableConditions
        label={`Условия списка: ${section.title}`}
        open={filtersOpen}
        hasFilters={view !== "all"}
        sorting={list.sorting}
        onSortingChange={list.setSorting}
        sortFields={list.sortFields}
        sortLabels={list.labels}
        onReset={() => {
          setView("all");
          list.setSorting([]);
        }}
      >
        {(filtersOpen || view !== "all") && (
          <TableFilterChip
            label="Акты"
            value={view === "all" ? "" : view}
            onChange={(v) => setView((v || "all") as ActsView)}
            options={actsViewOptions({
              canPost: true,
              canCreate,
              pending: lists.pending.length,
              mine: lists.mine.length,
            })}
          />
        )}
      </TableConditions>
      {/* Самые старые уже на экране: про остальные месяцы напомним, когда проведут эти. */}
      {pending && pending.count > 0 && !(view === "pending" && lists.pending.length > 0) && (
        <div
          role="status"
          className="flex flex-col gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm sm:flex-row sm:items-center sm:justify-between"
        >
          <p>
            {stockActsTitle(pending.count, kind)}.{detail ? ` ${detail}.` : ""}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={() => {
              if (pending.oldestAt) changeMonth(zonedMonth(pending.oldestAt, timezone));
              setView("pending");
            }}
          >
            Показать
          </Button>
        </div>
      )}
      {state.kind === "error" && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm"
        >
          <p>{state.message}</p>
          <Button variant="outline" size="sm" className="shrink-0" onClick={() => void reload()}>
            Повторить
          </Button>
        </div>
      )}
      {state.kind === "loading" && acts.length === 0 ? (
        <div className="space-y-3" aria-busy aria-label="Загружаем акты">
          <Skeleton className="h-24 rounded-lg" />
          <Skeleton className="h-24 rounded-lg" />
        </div>
      ) : shown.length > 0 ? (
        <ActsTable list={list} label={section.title} onPost={bulkPost.start} />
      ) : state.kind === "error" ? null : (
        <EmptyState
          icon={ClipboardList}
          illustration="empty"
          title={view === "pending" ? "За этот месяц всё проведено" : view === "mine" ? "За этот месяц ваших актов нет" : "За этот месяц актов нет"}
          description={view === "mine" ? "Здесь акты, которые вы оформили в Sheerly" : section.queueEmpty}
        />
      )}
      {sheet}
      {bulkPost.dialog}
      {shownAct && (
        <ActCard
          key={shownAct.id}
          open={!!openAct}
          card={openAct ?? shownAct}
          own={shownAct.author.id !== null && shownAct.author.id === me}
          // Плательщика выбирают в журнале «Актов списаний»: здесь журнал не открыт, а у
          // приготовления и переработки плательщика нет.
          targets={NO_TARGETS}
          canAssign={false}
          timezone={timezone}
          onClose={() => setOpenId(null)}
          onEdit={openEdit}
          onChanged={reload}
        />
      )}
    </PageFrame>
  );
}
