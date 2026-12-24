"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import { arrayMove } from "@dnd-kit/sortable";
import {
  FileText,
  Loader2,
  RefreshCw,
  SearchX,
  Settings,
} from "lucide-react";
import { toast } from "sonner";

import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { useExitValue } from "@/hooks/use-exit-value";
import { useDiscardGuard } from "@/components/shared/discard-changes-dialog";
import { AnimatedMoney, AnimatedNumber } from "@/components/shared/animated-money";
import { Metric, MetricStrip } from "@/components/shared/metric-strip";
import { MonthPicker } from "@/components/shared/month-picker";
import { PageFrame } from "@/components/shared/page-frame";
import { PeriodStepper } from "@/components/shared/period-stepper";
import {
  DataTable,
  TableColumnManager,
  TableConditions,
  TableControls,
  TableFilterChip,
  TableIconButton,
  TablePageHeader,
  TablePagination,
  TableSortPicker,
  useTableState,
} from "@/components/shared/table";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DrawerAvatar,
  DrawerSection,
  DrawerTimeline,
  DrawerTimelineItem,
} from "@/components/ui/drawer-blocks";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { formatMoney, type AmountRoundingScale } from "@/lib/format/amount";
import {
  formatDateCell,
  formatDayMonthShort,
  formatDayMonthTime,
} from "@/lib/format/date";
import { countRu } from "@/lib/format/plural";
import { stockActsOldestDetail, stockActsTitle } from "@/lib/home/attention-text";
import { STOCK_ACTS_CHANGED_EVENT, type PendingActs } from "@/lib/stock/acts/pending";
import type { SupplyFormOptions } from "@/lib/stock/acts/supply-form";
import { supplyStatusView } from "@/lib/stock/acts/words";
import { supplyNumber } from "@/lib/supplies/number";
import {
  type SupplyConfiguration,
  type SupplyFilters,
  type SupplyList,
  type SupplyRights,
  type SupplyRow,
} from "@/lib/supplies/types";
import {
  loadSupplies,
  loadSupplyConfiguration,
  requestSupplies,
  saveSupplyReadRules,
} from "./actions";
import { loadPendingStockActs } from "../writeoffs/acts-actions";
import { useCreateRequest } from "../_components/stock-acts-section";
import { AddSupplyButton } from "./_components/my-supplies";
import { PaymentBadge } from "./_components/payment-badge";
import { SupplyPanel } from "./_components/supply-panel";
import { useSupplySheet } from "./_components/supply-sheet";

const sameSupply = (a: SupplyRow, b: SupplyRow) => (a.act ? b.act?.id === a.act.id : b.id === a.id);

/** Строка одной накладной мимо фильтров списка; null — не нашлась или не загрузилась. */
async function loadSupplyRow(filters: SupplyFilters, row: SupplyRow, venueId: string): Promise<SupplyRow | null> {
  const { invoiceDate, number, providerId } = row.data;
  const found = await loadSupplies(
    {
      ...filters,
      month: invoiceDate.slice(0, 7),
      search: number.slice(0, 120),
      provider: providerId,
      view: "",
      paid: "",
      store: null,
      missing: true,
      page: 0,
      size: 100,
    },
    venueId,
  ).catch(() => null);
  return found?.rows.find((r) => sameSupply(row, r)) ?? null;
}

// ── Подписи ──────────────────────────────────────────────────

/** Этапы фонового чтения Quick Resto: сначала читаем, потом сверяем. */
const stages: Record<string, string> = {
  grid_first: "Читаем накладные из Quick Resto",
  financial_first: "Читаем оплаты из Quick Resto",
  grid_verify: "Сверяем накладные с Quick Resto",
  financial_verify: "Сверяем оплаты с Quick Resto",
};
type ColKey = "date" | "number" | "provider" | "store" | "amount" | "payment";
const labels: Record<ColKey, string> = {
  date: "Дата",
  number: "Накладная",
  provider: "Поставщик",
  store: "Склад",
  amount: "Сумма",
  payment: "Оплата",
};
const columnConfig = [
  { id: "date", defaultSize: 108 },
  { id: "number", defaultSize: 240 },
  { id: "provider", defaultSize: 292 },
  { id: "store", defaultSize: 200, defaultVisible: false },
  { id: "amount", defaultSize: 160 },
  { id: "payment", defaultSize: 180 },
];
const sortFields: ColKey[] = ["date", "number", "provider", "amount", "payment"];
/** Столбец таблицы → поле сортировки на сервере. Сервер сортирует по одному полю. */
const SERVER_SORT: Partial<Record<ColKey, SupplyFilters["sort"]>> = {
  date: "date",
  number: "number",
  provider: "provider",
  amount: "amount",
  payment: "paid",
};

const PAID_OPTIONS = [
  { value: "", label: "Все накладные" },
  { value: "paid", label: "Оплачено" },
  { value: "marked", label: "Отмечена, без расхода" },
  { value: "unpaid", label: "Не оплачено" },
  { value: "review", label: "Проверить" },
  { value: "draft", label: "Черновики" },
];

/** «2026-11» в поясе заведения. */
function monthIn(timeZone: string, at?: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
    })
      .format(at ? new Date(at) : new Date())
      .slice(0, 7);
  } catch {
    return new Date().toISOString().slice(0, 7);
  }
}
function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}
const MIN_MONTH = "2000-01";

// ── Мелкие части ─────────────────────────────────────────────

/** То же правило, что у сумм месяца в `supply_rows`: неотправленная накладная — ещё не документ. */
function isCounted(row: SupplyRow): boolean {
  return !row.act || ["pending", "posting", "posted"].includes(row.act.status);
}

// ── Экран ────────────────────────────────────────────────────

export function SuppliesClient({
  initial,
  initialFilters,
  amountRoundingScale,
  rights,
  pending,
  formOptions,
}: {
  initial: SupplyList;
  initialFilters: SupplyFilters;
  rights: SupplyRights;
  /** Сколько накладных ждут проведения за всё время; null — человек не проводит. */
  pending: PendingActs | null;
  /** Поставщики и склады для формы; нет — загрузятся при открытии. */
  formOptions?: SupplyFormOptions;
  amountRoundingScale: AmountRoundingScale;
}) {
  const money = useCallback(
    (cents: number) => formatMoney(cents / 100, "RUB", amountRoundingScale),
    [amountRoundingScale],
  );
  const [data, setData] = useState(initial),
    [filters, setFilters] = useState(initialFilters),
    [loading, setLoading] = useState(false),
    [searchOpen, setSearchOpen] = useState(false),
    [filtersOpen, setFiltersOpen] = useState(false),
    [error, setError] = useState("");
  const st = useTableState({
    tableId: "documents.supplies",
    columns: columnConfig,
  });

  const listSequence = useRef(0),
    filtersRef = useRef(filters),
    initialMonthChosen = useRef(!!initial.sourceVersion);
  filtersRef.current = filters;
  const change = (patch: Partial<SupplyFilters>) => {
    initialMonthChosen.current = true;
    setFilters((old) => ({ ...old, ...patch, page: 0 }));
  };

  const refresh = useCallback(
    async (f: SupplyFilters, quiet = false) => {
      const seq = ++listSequence.current;
      if (!quiet) setLoading(true);
      try {
        const next = await loadSupplies(f, initial.venueId);
        if (seq !== listSequence.current) return;
        // Первая загрузка после пустого заведения: открываем последний месяц
        // с накладными, а не пустой текущий.
        if (
          !initialMonthChosen.current &&
          next.sourceVersion &&
          next.months.length
        ) {
          initialMonthChosen.current = true;
          const selected = next.months.filter((m) => m <= f.month).at(-1);
          if (selected && selected !== f.month) {
            setFilters((old) => ({ ...old, month: selected, page: 0 }));
            return;
          }
        }
        setData(next);
        setError("");
        if (f.page > 0 && f.page * f.size >= next.total)
          setFilters((old) => ({ ...old, page: 0 }));
      } catch (e) {
        if (seq === listSequence.current)
          setError(
            e instanceof Error
              ? e.message
              : "Не удалось загрузить накладные. Проверьте соединение",
          );
      } finally {
        if (seq === listSequence.current) setLoading(false);
      }
    },
    [initial.venueId],
  );
  useEffect(() => {
    // Список с этими фильтрами уже прислал сервер: перечитывать его сразу
    // после открытия незачем — таблица мигала и могла смениться. Пока
    // фильтры — тот же объект, что пришёл с сервера, запроса нет.
    if (filters === initialFilters) return;
    const timer = setTimeout(() => void refresh(filters), 200);
    return () => clearTimeout(timer);
  }, [filters, refresh, initialFilters]);

  // Пока идёт чтение Quick Resto, список обновляется сам — только на
  // видимой вкладке, чтобы фоновые вкладки не дёргали сервер.
  const reading = ["pending", "running"].includes(data.job?.state ?? "");
  useEffect(() => {
    if (!reading) return;
    let busy = false;
    const tick = () => {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      void refresh(filtersRef.current, true).finally(() => {
        busy = false;
      });
    };
    const timer = setInterval(tick, 4000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [reading, refresh]);

  // ── Сортировка: сервер сортирует по одному полю ────────────
  const changeSorting = (next: SortingState) => {
    const one = next.slice(-1);
    st.setSorting(one);
    const key = one[0] ? SERVER_SORT[one[0].id as ColKey] : undefined;
    change(
      key ? { sort: key, desc: one[0].desc } : { sort: "date", desc: true },
    );
  };

  // ── Карточка и форма накладной ─────────────────────────────
  const [open, setOpen] = useState<SupplyRow | null>(null);
  // Пока карточка уезжает, её содержимое остаётся на месте.
  const shown = useExitValue(open);
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  const openSupply = (row: SupplyRow) => setOpen(row);
  const [waiting, setWaiting] = useState(pending);
  const reload = useCallback(async () => {
    // Из списка с фильтром накладная может уйти (была «Не оплачено» — отметили), а карточка остаётся: берём
    // её строку отдельно, иначе карточка показала бы прежнее состояние.
    const current = openRef.current;
    const fresh = current && (await loadSupplyRow(filtersRef.current, current, initial.venueId));
    if (fresh) setOpen((old) => (old && sameSupply(old, fresh) ? fresh : old));
    const [, next] = await Promise.all([
      refresh(filtersRef.current, true),
      rights.canPost ? loadPendingStockActs(initial.venueId, "supply").catch(() => null) : null,
    ]);
    if (!next?.ok) return;
    setWaiting(next.data);
    // Бейдж меню — то же число: пусть перечитает его сразу.
    window.dispatchEvent(new Event(STOCK_ACTS_CHANGED_EVENT));
  }, [refresh, rights.canPost, initial.venueId]);
  const { openNew, openEdit, sheet } = useSupplySheet({
    venueId: initial.venueId,
    initialOptions: formOptions,
    onSaved: reload,
  });
  useCreateRequest(rights.canCreate, openNew);
  const showPending = () =>
    change({ view: "pending", ...(waiting?.oldestAt ? { month: monthIn(data.timezone, waiting.oldestAt) } : {}) });
  const waitingDetail = waiting ? stockActsOldestDetail(waiting.oldestAt, new Date(), data.timezone, "supply") : null;

  // ── Настройки источника ────────────────────────────────────
  const settingsSequence = useRef(0);
  const [settingsOpen, setSettingsOpen] = useState(false),
    [config, setConfig] = useState<SupplyConfiguration | null>(null),
    [settingsError, setSettingsError] = useState(""),
    [ids, setIds] = useState<number[]>([]),
    [autoRead, setAutoRead] = useState(false),
    [interval, setReadInterval] = useState("60"),
    [comment, setComment] = useState(""),
    [saving, setSaving] = useState(false),
    [saveError, setSaveError] = useState(""),
    [showErrors, setShowErrors] = useState(false),
    [requesting, setRequesting] = useState(false);
  const openSettings = async () => {
    const seq = ++settingsSequence.current;
    setSettingsOpen(true);
    setConfig(null);
    setSettingsError("");
    setSaveError("");
    setShowErrors(false);
    setComment("");
    try {
      const next = await loadSupplyConfiguration(initial.venueId);
      if (seq !== settingsSequence.current) return;
      const rules = next.versions[0]?.config;
      setConfig(next);
      setIds(
        rules?.businessIds ??
          (next.companies.length === 1 ? [next.companies[0].id] : []),
      );
      setAutoRead(rules?.autoRead ?? false);
      setReadInterval(String(rules?.intervalMinutes ?? 60));
    } catch (e) {
      if (seq === settingsSequence.current)
        setSettingsError(
          e instanceof Error ? e.message : "Не удалось открыть настройки",
        );
    }
  };
  const oldRules = config?.versions[0]?.config;
  // Комментарий сам по себе ничего не меняет — «Сохранить» активна только
  // при изменении настроек.
  const dirty =
    !!config &&
    (autoRead !== (oldRules?.autoRead ?? false) ||
      interval !== String(oldRules?.intervalMinutes ?? 60) ||
      JSON.stringify(ids) !==
        JSON.stringify(
          oldRules?.businessIds ??
            (config.companies.length === 1 ? [config.companies[0].id] : []),
        ));
  const intervalNumber = Number(interval);
  const intervalError =
    !Number.isInteger(intervalNumber) ||
    intervalNumber < 15 ||
    intervalNumber > 1440
      ? "Укажите целое число минут от 15 до 1 440"
      : "";
  const idsError = ids.length ? "" : "Выберите заведение Quick Resto";
  const { guard, dialog: discardDialog } = useDiscardGuard(
    dirty || comment.trim() !== "",
    "Изменения настроек не сохранятся",
  );
  const closeSettings = () => {
    settingsSequence.current++;
    setSettingsOpen(false);
  };
  const saveSettings = async () => {
    if (!config || saving) return;
    const provider = config.provider ?? oldRules?.provider;
    if (!provider) {
      setSaveError(
        "Не удалось проверить подключение Quick Resto. Откройте настройки заново",
      );
      return;
    }
    if (intervalError || idsError) {
      setShowErrors(true);
      return;
    }
    setSaving(true);
    setSaveError("");
    try {
      await saveSupplyReadRules(
        initial.venueId,
        config.versions[0]?.version ?? 0,
        { autoRead, intervalMinutes: intervalNumber, businessIds: ids },
        provider,
        comment,
      );
      closeSettings();
      toast.success("Настройки источника сохранены");
      await refresh(filtersRef.current);
    } catch (e) {
      setSaveError(
        e instanceof Error ? e.message : "Не удалось сохранить настройки",
      );
    } finally {
      setSaving(false);
    }
  };
  const readSource = async () => {
    if (requesting) return;
    setRequesting(true);
    try {
      await requestSupplies(initial.venueId);
      await refresh(filtersRef.current, true);
      toast.success("Обновление накладных запущено");
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : "Не удалось запустить обновление",
      );
    } finally {
      setRequesting(false);
    }
  };
  const companies = config
    ? [
        ...config.companies,
        ...Object.entries(oldRules?.businessNames ?? {})
          .filter(([id]) => !config.companies.some((c) => c.id === Number(id)))
          .map(([id, name]) => ({ id: Number(id), name })),
      ]
    : [];
  // Заведение Quick Resto меняют только до первой загрузки: после неё смена
  // требует сверки уже сохранённых связей с расходами.
  const companiesLocked = !!oldRules && !!data.sourceVersion;

  // ── Таблица ────────────────────────────────────────────────
  const storeColumnVisible = st.columnVisibility.store !== false;
  const hasFilters =
    !!filters.view || !!filters.paid || !!filters.provider || !!filters.store || filters.missing;
  const isFiltered = hasFilters || filters.search.trim() !== "";
  const resetConditions = () => {
    st.setSorting([]);
    change({
      view: "",
      paid: "",
      provider: null,
      store: null,
      missing: false,
      search: "",
      sort: "date",
      desc: true,
    });
  };

  const columns = useMemo<ColumnDef<SupplyRow>[]>(
    () => [
      {
        id: "date",
        header: labels.date,
        size: 108,
        minSize: 84,
        cell: ({ row }) => (
          <span className="tabular-nums">
            {formatDateCell(row.original.data.invoiceDate) ?? "—"}
          </span>
        ),
      },
      {
        id: "number",
        header: labels.number,
        size: 240,
        minSize: 160,
        enableHiding: false,
        cell: ({ row }) => {
          const r = row.original;
          const act = r.act && !r.missing ? supplyStatusView(r.act.status) : null;
          const flag = r.missing
            ? "Нет в Quick Resto"
            : act
              ? r.act!.status === "posted" ? null : act.label
              : !r.data.processed
                ? "Черновик"
                : null;
          const warn = r.missing || act?.tone === "warning";
          const store = storeColumnVisible ? null : r.data.storeTitle;
          return (
            <div className="min-w-0">
              {/* Настоящая кнопка в первой ячейке: накладную можно открыть с клавиатуры. */}
              <button
                type="button"
                className="block max-w-full truncate text-left font-medium tabular-nums transition-colors duration-200 hover:text-brand"
                data-tip={`Накладная ${supplyNumber(r.data.number)}`}
                onClick={() => openSupply(r)}
              >
                {supplyNumber(r.data.number)}
              </button>
              {flag || store ? (
                <div className="mt-0.5 break-words text-xs text-muted-foreground">
                  {flag ? (
                    <span
                      className={
                        warn ? "text-amber-700 dark:text-amber-400" : ""
                      }
                      data-tip={
                        r.missing
                          ? "При последней проверке накладной не было в Quick Resto"
                          : act
                            ? flag
                            : "Накладная не проведена в Quick Resto"
                      }
                    >
                      {flag}
                    </span>
                  ) : null}
                  {flag && store ? " · " : null}
                  {store}
                </div>
              ) : null}
            </div>
          );
        },
      },
      {
        id: "provider",
        header: labels.provider,
        size: 292,
        minSize: 160,
        cell: ({ row }) => {
          const r = row.original;
          return (
            <div className="min-w-0">
              {r.data.providerName ? (
                <span className="block break-words">{r.data.providerName}</span>
              ) : (
                <span className="text-muted-foreground">Не указан</span>
              )}
              {r.data.issues.length > 0 && (
                <span
                  className="mt-0.5 block truncate text-xs text-amber-700 dark:text-amber-400"
                  data-tip={r.data.issues.join(" · ")}
                >
                  Проверить данные
                </span>
              )}
            </div>
          );
        },
      },
      {
        id: "store",
        header: labels.store,
        size: 200,
        minSize: 120,
        cell: ({ row }) => (
          <span className="block break-words">{row.original.data.storeTitle}</span>
        ),
      },
      {
        id: "amount",
        header: labels.amount,
        size: 160,
        minSize: 110,
        cell: ({ row }) =>
          isCounted(row.original) ? (
            money(row.original.data.amountCents)
          ) : (
            <span className="text-muted-foreground" data-tip="Не входит в суммы месяца, пока накладной нет в Quick Resto">
              {money(row.original.data.amountCents)}
            </span>
          ),
      },
      {
        id: "payment",
        header: labels.payment,
        size: 180,
        // Самая длинная подпись — «Проверить оплату»: бейдж не режем.
        minSize: 160,
        cell: ({ row }) => <PaymentBadge row={row.original} />,
      },
    ],
    [money, storeColumnVisible],
  );

  const table = useReactTable({
    data: data.rows,
    columns,
    state: {
      sorting: st.sorting,
      pagination: { pageIndex: filters.page, pageSize: filters.size },
      columnVisibility: { ...st.columnVisibility, number: true },
      columnOrder: st.columnOrder,
      columnSizing: st.columnSizing,
    },
    getRowId: (r) => r.id,
    getCoreRowModel: getCoreRowModel(),
    manualSorting: true,
    manualPagination: true,
    rowCount: data.total,
    onColumnVisibilityChange: st.setColumnVisibility,
    onColumnSizingChange: st.setColumnSizing,
    autoResetPageIndex: false,
  });

  // ── Шапка ──────────────────────────────────────────────────
  const currentMonth = monthIn(data.timezone);
  const checkedText = data.checkedAt
    ? formatDayMonthTime(data.checkedAt, new Date(), data.timezone)
    : null;
  const refreshButton =
    data.canConfigure && data.configured ? (
      <span
        className="inline-flex"
        data-tip={
          reading
            ? "Идёт обновление из Quick Resto"
            : checkedText
              ? `Quick Resto проверен ${checkedText}`
              : "Прочитать накладные и оплаты из Quick Resto"
        }
      >
        <Button
          size="sm"
          className="h-9 gap-2"
          disabled={reading || requesting}
          onClick={() => void readSource()}
        >
          <RefreshCw
            className={
              reading || requesting
                ? "size-4 animate-spin motion-reduce:animate-none"
                : "size-4"
            }
          />
          {reading ? "Обновляются…" : "Обновить накладные"}
        </Button>
      </span>
    ) : null;

  const jobError = data.job?.error ?? "";

  return (
    <PageFrame className="flex min-w-0 flex-col gap-4">
      <Breadcrumbs
        items={[{ label: "Документы" }, { label: "Приходные накладные" }]}
      />
      <TablePageHeader
        title="Приходные накладные"
        count={data.total}
        period={
          <>
            <PeriodStepper
              previous="Предыдущий месяц"
              next="Следующий месяц"
              previousDisabled={filters.month <= MIN_MONTH}
              onPrevious={() => change({ month: shiftMonth(filters.month, -1) })}
              onNext={() => change({ month: shiftMonth(filters.month, 1) })}
            >
              <MonthPicker
                variant="period"
                prefix=""
                ariaLabel="Месяц накладных"
                value={filters.month + "-01"}
                min={MIN_MONTH + "-01"}
                onChange={(month) => change({ month: month.slice(0, 7) })}
              />
            </PeriodStepper>
            {filters.month !== currentMonth ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-9 max-sm:hidden"
                onClick={() => change({ month: currentMonth })}
              >
                Сегодня
              </Button>
            ) : null}
          </>
        }
        actions={
          <TableControls
            search={{
              value: filters.search,
              onChange: (search) => change({ search: search.slice(0, 120) }),
              open: searchOpen,
              onOpenChange: setSearchOpen,
              placeholder: "Номер или поставщик",
            }}
            filters={{
              active: hasFilters,
              onClick: () => setFiltersOpen((v) => !v),
            }}
            sort={{
              active: st.sorting.length > 0,
              content: (
                <TableSortPicker
                  sorting={st.sorting}
                  onChange={changeSorting}
                  fields={sortFields}
                  labels={labels}
                />
              ),
            }}
            columns={{
              content: (
                <TableColumnManager
                  columns={st.columnOrder.map((id) => {
                    const c = table.getColumn(id)!;
                    return {
                      id,
                      label: labels[id as ColKey],
                      visible: c.getIsVisible(),
                      canHide: c.getCanHide(),
                    };
                  })}
                  onVisibilityChange={(id, v) =>
                    table.getColumn(id)?.toggleVisibility(v)
                  }
                  onMoveColumn={(a, b) =>
                    st.setColumnOrder((order) =>
                      arrayMove(order, order.indexOf(a), order.indexOf(b)),
                    )
                  }
                  onReset={st.resetColumns}
                />
              ),
            }}
            secondaryActions={
              data.canConfigure ? (
                <>
                  {rights.canCreate && data.configured ? (
                    <TableIconButton
                      label={reading ? "Идёт обновление из Quick Resto" : "Обновить из Quick Resto"}
                      disabled={reading || requesting}
                      onClick={() => void readSource()}
                    >
                      <RefreshCw
                        className={reading || requesting ? "animate-spin motion-reduce:animate-none" : undefined}
                      />
                    </TableIconButton>
                  ) : null}
                  <TableIconButton
                    label="Настройки источника"
                    onClick={() => void openSettings()}
                  >
                    <Settings />
                  </TableIconButton>
                </>
              ) : null
            }
            primaryActions={rights.canCreate ? <AddSupplyButton onClick={openNew} /> : refreshButton}
          />
        }
      />
      <TableConditions
        label="Условия списка накладных"
        open={filtersOpen}
        hasFilters={hasFilters}
        sorting={st.sorting}
        onSortingChange={changeSorting}
        sortFields={sortFields}
        sortLabels={labels}
        search={filters.search}
        onSearchClear={() => change({ search: "" })}
        onReset={resetConditions}
      >
        {(filtersOpen || !!filters.view) && (rights.canPost || rights.canCreate) && (
          <TableFilterChip
            label="Накладные"
            value={filters.view}
            onChange={(view) => change({ view: view as SupplyFilters["view"] })}
            options={[
              { value: "", label: "Все накладные" },
              ...(rights.canPost ? [{ value: "pending", label: "Ждут проведения" }] : []),
              ...(rights.canCreate ? [{ value: "mine", label: "Мои накладные" }] : []),
            ]}
          />
        )}
        {(filtersOpen || !!filters.paid) && (
          <TableFilterChip
            label="Оплата"
            value={filters.paid}
            onChange={(paid) => change({ paid: paid as SupplyFilters["paid"] })}
            options={PAID_OPTIONS}
          />
        )}
        {(filtersOpen || !!filters.provider) && (
          <TableFilterChip
            label="Поставщик"
            value={filters.provider ? String(filters.provider) : ""}
            onChange={(id) => change({ provider: id ? Number(id) : null })}
            searchPlaceholder="Найти поставщика"
            options={[
              { value: "", label: "Все поставщики" },
              ...data.providers.map((p) => ({
                value: String(p.id),
                label: p.name,
              })),
            ]}
          />
        )}
        {(filtersOpen || !!filters.store) && (
          <TableFilterChip
            label="Склад"
            value={filters.store ? String(filters.store) : ""}
            onChange={(id) => change({ store: id ? Number(id) : null })}
            options={[
              { value: "", label: "Все склады" },
              ...data.stores.map((s) => ({ value: String(s.id), label: s.name })),
            ]}
          />
        )}
        {(filtersOpen || filters.missing) && (
          <TableFilterChip
            label="Нет в Quick Resto"
            value={filters.missing ? "show" : ""}
            onChange={(v) => change({ missing: v === "show" })}
            options={[
              { value: "", label: "Скрывать" },
              { value: "show", label: "Показывать" },
            ]}
          />
        )}
      </TableConditions>

      {waiting && waiting.count > 0 && !(filters.view === "pending" && data.rows.length > 0) && (
        <div
          role="status"
          className="flex flex-col gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm sm:flex-row sm:items-center sm:justify-between"
        >
          <p>
            {stockActsTitle(waiting.count, "supply")}.{waitingDetail ? ` ${waitingDetail}.` : ""}
          </p>
          <Button variant="outline" size="sm" className="shrink-0" onClick={showPending}>
            Показать
          </Button>
        </div>
      )}
      {reading && (
        <p role="status" className="text-sm text-muted-foreground">
          {stages[data.job?.phase ?? ""] ?? "Ждём начала обновления"}
          {data.job?.cursor
            ? ` · ${countRu(data.job.cursor, "накладная", "накладные", "накладных")}`
            : ""}
          . Пока обновление идёт, показаны прежние данные
        </p>
      )}
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
        >
          <p className="min-w-0 flex-1">{error}</p>
          <Button
            variant="outline"
            size="sm"
            className="h-8"
            onClick={() => void refresh(filters)}
          >
            Повторить
          </Button>
        </div>
      )}
      {!reading && jobError && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
        >
          <p className="min-w-0 flex-1">
            Не удалось обновить накладные из Quick Resto: {jobError}
          </p>
          {data.canConfigure && data.configured ? (
            <Button
              variant="outline"
              size="sm"
              className="h-8"
              disabled={requesting}
              onClick={() => void readSource()}
            >
              Повторить
            </Button>
          ) : null}
        </div>
      )}

      {data.sourceVersion || data.rows.length > 0 ? (
        <MetricStrip label="Итоги за месяц">
          <Metric
            primary
            label="Сумма накладных"
            value={<AnimatedMoney value={data.amountCents / 100} scale={amountRoundingScale} />}
            hint={
              isFiltered
                ? "С учётом поиска и фильтров"
                : checkedText
                  ? `Quick Resto проверен ${checkedText}`
                  : undefined
            }
          />
          <Metric label="Оплачено" value={<AnimatedMoney value={data.paidCents / 100} scale={amountRoundingScale} />} hint="Подтверждено расходами" />
          <Metric label="Не оплачено" value={<AnimatedMoney value={data.unpaidCents / 100} scale={amountRoundingScale} />} hint="Осталось связать с расходами" />
          <Metric
            label="Проверить оплату"
            value={<AnimatedNumber value={data.reviewCount} />}
            hint={
              data.reviewCount
                ? "Расход или сумма накладной изменились"
                : "Всё сходится"
            }
          />
        </MetricStrip>
      ) : null}

      {!data.sourceVersion && !data.rows.length && !isFiltered ? (
        <EmptyState
          icon={FileText}
          title="Накладные ещё не загружены"
          description={
            !data.canConfigure
              ? "Накладные из Quick Resto загружает владелец аккаунта"
              : data.configured
                ? "Загрузите накладные и оплаты из Quick Resto"
                : "Выберите заведение Quick Resto в настройках, затем загрузите накладные"
          }
          action={
            data.canConfigure ? (
              <Button
                disabled={reading || requesting}
                onClick={() =>
                  void (data.configured ? readSource() : openSettings())
                }
              >
                {reading || requesting ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : data.configured ? (
                  <RefreshCw className="size-4" />
                ) : (
                  <Settings className="size-4" />
                )}
                {data.configured ? "Загрузить накладные" : "Настроить источник"}
              </Button>
            ) : undefined
          }
        />
      ) : !data.rows.length && isFiltered ? (
        <EmptyState
          icon={SearchX}
          title="Накладные не найдены"
          description="Измените условия поиска или сбросьте фильтры"
          action={
            <Button variant="outline" onClick={resetConditions}>
              Очистить все
            </Button>
          }
        />
      ) : !data.rows.length ? (
        <EmptyState
          icon={FileText}
          title="За этот месяц накладных нет"
          description="Выберите другой месяц"
        />
      ) : (
        <>
          <div
            aria-busy={loading}
            className={loading ? "opacity-60 transition-opacity" : undefined}
          >
            <DataTable
              table={table}
              label="Приходные накладные"
              labels={labels}
              onColumnSizingChange={st.setColumnSizing}
              sorting={st.sorting}
              onSortingChange={changeSorting}
              sortable={sortFields}
              numeric={["amount"]}
              onRowClick={(row) => openSupply(row.original)}
              empty={null}
              totals={{ amount: money(data.amountCents) }}
              mobile={{
                label: "Карточки накладных",
                nameColumn: "number",
                statusColumn: "payment",
                row: (r) => ({
                  title: r.data.providerName || <span className="text-muted-foreground">Поставщик не указан</span>,
                  value: isCounted(r) ? (
                    money(r.data.amountCents)
                  ) : (
                    <span className="text-muted-foreground">{money(r.data.amountCents)}</span>
                  ),
                  meta: [
                    supplyNumber(r.data.number),
                    formatDayMonthShort(r.data.invoiceDate),
                    r.data.storeTitle,
                    r.missing ? (
                      <span className="text-amber-700 dark:text-amber-400">нет в Quick Resto</span>
                    ) : r.act ? (
                      r.act.status === "posted" ? null : (
                        <span className={supplyStatusView(r.act.status)?.tone === "warning" ? "text-amber-700 dark:text-amber-400" : undefined}>
                          {supplyStatusView(r.act.status)?.label.replace(/^./, (c) => c.toLowerCase())}
                        </span>
                      )
                    ) : !r.data.processed ? (
                      "черновик"
                    ) : null,
                    r.data.issues.length > 0 ? (
                      <span className="text-amber-700 dark:text-amber-400">проверить данные</span>
                    ) : null,
                  ],
                  status: <PaymentBadge row={r} />,
                }),
              }}
            />
          </div>
          <TablePagination
            pageIndex={filters.page}
            pageSize={filters.size}
            total={data.total}
            onPageChange={(page) => setFilters((old) => ({ ...old, page }))}
            onPageSizeChange={(size) =>
              setFilters((old) => ({
                ...old,
                page: 0,
                size: size as SupplyFilters["size"],
              }))
            }
          />
        </>
      )}

      {shown && (
        <SupplyPanel
          key={shown.act?.id ?? shown.id}
          open={open !== null}
          row={data.rows.find((r) => sameSupply(shown, r)) ?? shown}
          venueId={initial.venueId}
          timezone={data.timezone}
          rights={rights}
          money={money}
          onClose={() => setOpen(null)}
          onEdit={openEdit}
          onChanged={reload}
        />
      )}
      {sheet}

      {/* ── Панель настроек источника ────────────────────── */}
      <EditDrawer
        open={settingsOpen}
        onOpenChange={(open) => {
          if (!open && !saving) guard(closeSettings);
        }}
        title="Настройки источника"
        description="Quick Resto"
        footer={
          config ? (
            <>
              <Button
                variant="outline"
                disabled={saving}
                onClick={() => guard(closeSettings)}
              >
                Отмена
              </Button>
              <Button
                className="min-w-32"
                disabled={saving || !dirty}
                onClick={() => void saveSettings()}
              >
                {saving ? "Сохраняем…" : "Сохранить"}
              </Button>
            </>
          ) : undefined
        }
      >
        {settingsError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
          >
            <p className="min-w-0 flex-1">{settingsError}</p>
            <Button
              variant="outline"
              size="sm"
              className="h-8"
              onClick={() => void openSettings()}
            >
              Повторить
            </Button>
          </div>
        ) : !config ? (
          <div role="status" aria-label="Загружаем настройки" className="space-y-5">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-16 rounded-lg" />
            <Skeleton className="h-5 w-32" />
            <Skeleton className="h-24 rounded-lg" />
          </div>
        ) : (
          <form
            className="flex flex-col gap-5 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              if (dirty) void saveSettings();
            }}
          >
            <button type="submit" tabIndex={-1} aria-hidden className="sr-only" />
            {config.sourceError && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
                {config.sourceError}
              </div>
            )}
            <DrawerSection
              title="Заведения Quick Resto"
              description={
                companiesLocked
                  ? "Заведение меняют только до первой загрузки накладных"
                  : undefined
              }
            >
              <fieldset className="space-y-3">
                <legend className="sr-only">Заведения Quick Resto</legend>
                {companies.length ? (
                  companies.map((company) => (
                    <label key={company.id} className="flex items-center gap-3">
                      <Checkbox
                        checked={ids.includes(company.id)}
                        disabled={saving || companiesLocked}
                        onCheckedChange={(checked) =>
                          setIds((old) =>
                            (checked
                              ? [...old, company.id]
                              : old.filter((id) => id !== company.id)
                            ).sort((a, b) => a - b),
                          )
                        }
                      />
                      {company.name}
                    </label>
                  ))
                ) : (
                  <p className="text-muted-foreground">
                    В Quick Resto нет доступных заведений
                  </p>
                )}
                {showErrors && idsError ? (
                  <p className="text-xs text-destructive">{idsError}</p>
                ) : null}
              </fieldset>
            </DrawerSection>
            <DrawerSection title="Обновление">
              <label className="flex items-center justify-between gap-4">
                <span>Обновлять накладные автоматически</span>
                <Switch
                  checked={autoRead}
                  disabled={saving}
                  onCheckedChange={setAutoRead}
                />
              </label>
              <Field
                id="supply-read-interval"
                label="Интервал, минут"
                hint="От 15 до 1 440"
                error={showErrors && intervalError ? intervalError : null}
              >
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    inputMode="numeric"
                    min={15}
                    max={1440}
                    value={interval}
                    disabled={saving}
                    onChange={(e) => setReadInterval(e.target.value)}
                  />
                )}
              </Field>
              <p className="text-xs text-muted-foreground">
                Обновление читает накладные и оплаты из Quick Resto. Операции и
                остатки счетов оно не меняет
              </p>
            </DrawerSection>
            <DrawerSection title="Комментарий">
              <Textarea
                aria-label="Комментарий к изменению"
                value={comment}
                maxLength={1000}
                rows={3}
                disabled={saving}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Необязательно. Например, включили автообновление"
              />
            </DrawerSection>
            {saveError ? (
              <p role="alert" className="text-sm text-destructive">
                {saveError}
              </p>
            ) : null}
            {config.versions.length > 0 && (
              <DrawerSection title="История настроек">
                <DrawerTimeline>
                  {config.versions.map((v, index) => (
                    <DrawerTimelineItem
                      key={v.id}
                      last={index === config.versions.length - 1}
                      avatar={<DrawerAvatar name={v.actor_name} />}
                      title={`Версия ${v.version} · ${
                        v.config.autoRead
                          ? `каждые ${v.config.intervalMinutes} мин`
                          : "обновление вручную"
                      }`}
                      meta={`${v.actor_name} · ${
                        formatDayMonthTime(v.created_at, new Date(), data.timezone) ?? "—"
                      }`}
                    >
                      <p className="break-words text-xs text-muted-foreground">
                        {v.reason}
                      </p>
                    </DrawerTimelineItem>
                  ))}
                </DrawerTimeline>
              </DrawerSection>
            )}
          </form>
        )}
      </EditDrawer>
      {discardDialog}
    </PageFrame>
  );
}
