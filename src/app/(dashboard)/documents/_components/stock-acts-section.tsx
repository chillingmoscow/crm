"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CookingPot, PackageMinus } from "lucide-react";
import { useSearchParams } from "next/navigation";

import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { MonthPicker } from "@/components/shared/month-picker";
import { TabsRow } from "@/components/shared/overview-toggle";
import { PageFrame } from "@/components/shared/page-frame";
import { PeriodStepper } from "@/components/shared/period-stepper";
import { MyActs } from "@/components/shared/stock-acts/my-acts";
import { useStockActSheet } from "@/components/shared/stock-acts/act-sheet";
import { TablePageHeader } from "@/components/shared/table";
import tabStyle from "@/components/shared/workspace-tabs.module.css";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useExitValue } from "@/hooks/use-exit-value";
import { unwrapAction, type ActionResult } from "@/lib/actions/result";
import type { StockActCard } from "@/lib/stock/acts/card";
import { ACT_SECTION, actStatusView, type ActFormSetup, type ActKind } from "@/lib/stock/acts/form";
import { isPendingAct } from "@/lib/stock/acts/pending";
import { loadMyStockActs, loadPostedStockActsMonth, loadStockActsQueue } from "../writeoffs/acts-actions";
import { ActCard } from "../writeoffs/_components/act-card";
import { ActsQueue } from "../writeoffs/_components/acts-queue";

type Tab = "pending" | "posted" | "mine";
type ListState = { kind: "ready" } | { kind: "loading" } | { kind: "error"; message: string };
type ActsResult = ActionResult<StockActCard[]>;

/** Акты в Sheerly оформляют с декабря 2026: раньше листать нечего. */
const MIN_MONTH = "2026-12-01";
const KIND_ICON = { writeoff: PackageMinus, cooking: CookingPot } as const;
const NO_TARGETS = { departments: [], employees: [] };

function shiftMonth(month: string, delta: number): string {
  const d = new Date(`${month}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + delta);
  return `${d.toISOString().slice(0, 7)}-01`;
}

/**
 * Список актов: первый ответ — с сервера, дальше его перечитывает серверное действие
 * (CLAUDE.md, «Запись адреса…»). Ответ, который обогнал более новый запрос, отбрасывается.
 */
function useActList(load: () => Promise<ActsResult>, initial: ActsResult | null) {
  const [acts, setActs] = useState<StockActCard[]>(initial?.ok ? initial.data : []);
  const [state, setState] = useState<ListState>(
    initial === null ? { kind: "loading" } : initial.ok ? { kind: "ready" } : { kind: "error", message: initial.error },
  );
  const request = useRef(0);
  const reload = useCallback(async () => {
    const own = ++request.current;
    setState((s) => (s.kind === "error" ? { kind: "loading" } : s));
    try {
      const next = unwrapAction(await load());
      if (own !== request.current) return;
      setActs(next);
      setState({ kind: "ready" });
    } catch (e) {
      if (own !== request.current) return;
      setState({ kind: "error", message: e instanceof Error ? e.message : "Не удалось загрузить акты" });
    }
  }, [load]);
  const clear = useCallback(() => {
    setActs([]);
    setState({ kind: "loading" });
  }, []);
  return { acts, state, reload, clear };
}

export function StockActsSection({
  kind,
  venueId,
  timezone,
  currentMonth,
  canCreate,
  canPost,
  initialMine,
  initialQueue,
  setup,
}: {
  kind: ActKind;
  venueId: string;
  timezone: string;
  /** Первое число текущего месяца заведения. */
  currentMonth: string;
  canCreate: boolean;
  canPost: boolean;
  initialMine: ActsResult | null;
  initialQueue: ActsResult | null;
  setup?: ActFormSetup;
}) {
  const section = ACT_SECTION[kind];
  const Icon = KIND_ICON[kind];
  const params = useSearchParams();
  const [tab, setTab] = useState<Tab>(() => {
    if (!canPost) return "mine";
    const wanted = params.get("tab");
    if (wanted === "mine" && canCreate) return "mine";
    return wanted === "posted" ? "posted" : "pending";
  });
  const [month, setMonth] = useState(currentMonth);

  const mine = useActList(useCallback(() => loadMyStockActs(venueId, kind), [venueId, kind]), initialMine);
  const queue = useActList(useCallback(() => loadStockActsQueue(venueId, kind), [venueId, kind]), initialQueue);
  const posted = useActList(
    useCallback(() => loadPostedStockActsMonth(venueId, kind, month.slice(0, 7)), [venueId, kind, month]),
    null,
  );
  const reloadPosted = posted.reload;
  // Проведённые читаются при открытии вкладки и при смене месяца.
  useEffect(() => {
    if (tab === "posted") void reloadPosted();
  }, [tab, reloadPosted]);

  const reloadAll = useCallback(
    () =>
      Promise.all([
        canCreate ? mine.reload() : null,
        canPost ? queue.reload() : null,
        canPost && tab === "posted" ? reloadPosted() : null,
      ]),
    [canCreate, canPost, mine.reload, queue.reload, reloadPosted, tab], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const { openNew, openEdit, sheet } = useStockActSheet({ venueId, kind, initialSetup: setup, onSaved: reloadAll });

  // `?create=1` (быстрое действие в поиске) открывает форму один раз и убирается из адреса.
  const createRequested = params.get("create") === "1";
  useEffect(() => {
    if (!createRequested) return;
    window.history.replaceState(null, "", window.location.pathname);
    if (canCreate) openNew();
  }, [createRequested, canCreate, openNew]);

  const [openId, setOpenId] = useState<string | null>(null);
  const openAct = [...queue.acts, ...posted.acts].find((a) => a.id === openId) ?? null;
  const shownAct = useExitValue(openAct);

  const pendingCount = queue.acts.filter((a) => isPendingAct(a.status)).length;
  const mineCount = mine.acts.filter((a) => actStatusView(a.status) !== null).length;
  const changeMonth = (next: string) => {
    posted.clear();
    setMonth(next);
  };

  const myActs = (
    <MyActs
      kind={kind}
      acts={mine.acts}
      state={mine.state}
      onRetryLoad={() => void mine.reload()}
      onEdit={openEdit}
      onChanged={reloadAll}
    />
  );

  return (
    <PageFrame className="space-y-4">
      <Breadcrumbs items={[{ label: "Документы" }, { label: section.title }]} />
      <TablePageHeader
        title={section.title}
        period={
          tab === "posted" ? (
            <PeriodStepper
              previous="Предыдущий месяц"
              next="Следующий месяц"
              previousDisabled={month <= MIN_MONTH}
              nextDisabled={month >= currentMonth}
              onPrevious={() => changeMonth(shiftMonth(month, -1))}
              onNext={() => changeMonth(shiftMonth(month, 1))}
            >
              <MonthPicker
                variant="period"
                prefix=""
                ariaLabel="Месяц проведённых актов"
                value={month}
                min={MIN_MONTH}
                max={currentMonth}
                onChange={changeMonth}
              />
            </PeriodStepper>
          ) : undefined
        }
        actions={
          canCreate ? (
            <Button size="sm" onClick={openNew}>
              <Icon />
              <span className="sm:hidden">{section.createShort}</span>
              <span className="hidden sm:inline">{section.create}</span>
            </Button>
          ) : undefined
        }
      />
      {canPost ? (
        <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className={tabStyle.tabs}>
          <TabsRow
            tabs={
              <TabsList aria-label={section.title}>
                <TabsTrigger value="pending">Ждут проведения{pendingCount ? ` (${pendingCount})` : ""}</TabsTrigger>
                <TabsTrigger value="posted">Проведённые</TabsTrigger>
                {canCreate && <TabsTrigger value="mine">Мои акты{mineCount ? ` (${mineCount})` : ""}</TabsTrigger>}
              </TabsList>
            }
          />
          <TabsContent value="pending" className="!mt-0">
            <ActsQueue
              acts={queue.acts}
              posted={[]}
              state={queue.state}
              timezone={timezone}
              emptyDescription={section.queueEmpty}
              onRetryLoad={() => void queue.reload()}
              onOpen={(card) => setOpenId(card.id)}
            />
          </TabsContent>
          <TabsContent value="posted" className="!mt-0">
            <ActsQueue
              acts={posted.acts}
              posted={[]}
              state={posted.state}
              timezone={timezone}
              label="Проведённые акты"
              emptyTitle="За этот месяц проведённых актов нет"
              emptyDescription="Здесь только акты, оформленные в Sheerly"
              onRetryLoad={() => void posted.reload()}
              onOpen={(card) => setOpenId(card.id)}
            />
          </TabsContent>
          {canCreate && (
            <TabsContent value="mine" className="!mt-0">
              {myActs}
            </TabsContent>
          )}
        </Tabs>
      ) : (
        <section aria-labelledby="my-acts-title" className="space-y-4">
          <h2 id="my-acts-title" className="text-base font-semibold">
            Мои акты за 30 дней
          </h2>
          {myActs}
        </section>
      )}
      {sheet}
      {shownAct && (
        <ActCard
          key={shownAct.id}
          open={!!openAct}
          card={openAct ?? shownAct}
          // Плательщика выбирают в журнале «Актов списаний»: здесь журнал не открыт, а у
          // приготовления плательщика нет.
          targets={NO_TARGETS}
          canAssign={false}
          timezone={timezone}
          onClose={() => setOpenId(null)}
          onEdit={openEdit}
          onChanged={reloadAll}
        />
      )}
    </PageFrame>
  );
}
