"use client";
import { useExitValue } from "@/hooks/use-exit-value";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import { arrayMove } from "@dnd-kit/sortable";
import {
  CheckCheck,
  ClipboardList,
  Loader2,
  RefreshCw,
  SearchX,
  Settings,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { PageFrame } from "@/components/shared/page-frame";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { MonthPicker } from "@/components/shared/month-picker";
import { PeriodStepper } from "@/components/shared/period-stepper";
import { Metric, MetricStrip } from "@/components/shared/metric-strip";
import { Money } from "@/components/shared/money";
import { AnimatedMoney, AnimatedNumber } from "@/components/shared/animated-money";
import {
  DataTable,
  TableBulkBar,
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
import { EmptyState } from "@/components/ui/empty-state";
import { StatusBadge } from "@/components/ui/status-badge";
import { useStockActSheet } from "@/components/shared/stock-acts/act-sheet";
import { useBulkPost } from "@/components/shared/stock-acts/bulk-post";
import {
  actsViewOptions,
  actsViewRows,
  mergeActs,
  NO_NUMBER,
  writeoffNumber,
  type ActsView,
  type JournalRow,
} from "@/lib/stock/writeoff-acts";
import { csvCell } from "@/lib/sales/csv";
import { formatDateCell, formatDateFull, formatDayMonthShort } from "@/lib/format/date";
import { countRu } from "@/lib/format/plural";
import { cn } from "@/lib/utils";
import {
  writeoffRows,
  writeoffTotal,
  type WriteoffPoolFilter,
  type WriteoffPoolView,
} from "@/lib/stock/writeoff-view";
import {
  writeoffCounts,
  writeoffPoolKey,
  writeoffPoolLabel,
  writeoffPoolState,
  type WriteoffPoolAssignment,
} from "@/lib/stock/writeoff-pools";
import {
  currentWriteoffSources,
  writeoffDeductionStatus,
  type PostedWriteoffDeduction,
  type WriteoffDeductionStatus,
} from "@/lib/stock/writeoff-deduction-status";
import { writeoffBulkSummary } from "@/lib/stock/writeoff-journal";
import { WriteoffDrawer } from "./writeoff-drawer";
import { BulkPoolDialog } from "./bulk-pool-dialog";
import {
  WriteoffDeductionLine,
  payrollMonthHref,
  writeoffMonthName,
} from "./deduction-status";
import {
  applyWriteoffConditions,
  writeoffStatusTone,
} from "./writeoff-format";
import {
  loadWriteoffs,
  loadWriteoffDeduction,
  requestWriteoffs,
  assignWriteoffPool,
  assignWriteoffPoolBulk,
  type WriteoffData,
} from "./actions";
import { AddActButton } from "../_components/stock-acts-section";
import { ActPreview, type ActPreviewLine } from "../_components/act-preview";
import { useMonthActs, type InitialMonthActs } from "../_components/use-month-acts";
import { ActCard } from "./_components/act-card";
import { stockActsOldestDetail, stockActsTitle } from "@/lib/home/attention-text";
import { unwrapAction } from "@/lib/actions/result";
import { canPostNow, isPendingAct, zonedMonth, type PendingActs } from "@/lib/stock/acts/pending";

const definitions = [
  { id: "date", label: "Дата", size: 108, min: 84, visible: true },
  { id: "name", label: "Акт", size: 232, min: 160, visible: true },
  { id: "reason", label: "Причина", size: 200, min: 180, visible: true },
  { id: "pool", label: "Кто платит", size: 180, min: 110, visible: true },
  { id: "store", label: "Склад", size: 160, min: 90, visible: false },
  { id: "status", label: "Статус", size: 235, min: 225, visible: true },
  { id: "quantity", label: "Недостача", size: 130, min: 110, visible: false },
  { id: "total", label: "Сумма", size: 140, min: 100, visible: true },
] as const;
/** Позиции акта для мини-окна: из Quick Resto, а пока журнал акта не знает — из Sheerly. */
function previewLines(r: JournalRow): ActPreviewLine[] {
  return r.native
    ? r.native.payload.lines.map((l) => ({ id: String(l.id), name: l.name, unit: l.unit, quantity: l.quantity }))
    : (r.act?.lines ?? []).map((l) => ({ id: l.id, name: l.name, unit: l.unitName, quantity: l.quantity }));
}
const columnsConfig = definitions.map((c) => ({
  id: c.id,
  defaultSize: c.size,
  defaultVisible: c.visible,
}));
const labels: Record<string, string> = Object.fromEntries(
  definitions.map((c) => [c.id, c.label]),
);
const sortable = new Set<string>(definitions.map((c) => c.id));
const MIN_MONTH = "2000-01-01";
const MONTH_PARAM = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Колонка «Кто платит»: подпись, состояние и пометка акта по данным страницы. */
function poolView(data: WriteoffData) {
  const marks = new Map(
    data.assignments.map(
      (m) => [writeoffPoolKey(m.venue_id, m.external_id), m] as const,
    ),
  );
  const names = {
    departments: new Map(data.targets.departments.map((d) => [d.id, d.name])),
    employees: new Map(data.targets.employees.map((e) => [e.id, e.name])),
  };
  // Расчёт месяца принимает пометку только на действующее подразделение
  // заведения: журнал считает так же, иначе акт «разнесён» здесь, а месяц
  // стоит с «актом без плательщика».
  const activeDepartments = new Set(
    data.targets.departments.filter((d) => !d.archived).map((d) => d.id),
  );
  return (d: WriteoffData["documents"][number]): WriteoffPoolView => {
    const assignment = marks.get(writeoffPoolKey(d.venue_id, d.external_id));
    const state = writeoffPoolState(d, assignment, { activeDepartments });
    return {
      assignment,
      // Всё из одного состояния: подпись, фильтр и плашка не могут разойтись.
      // «Нужна сверка суммы» блокирует месяц так же, как неразнесённый акт.
      poolState:
        state === "unassigned" || state === "needs_check"
          ? "unassigned"
          : state === "assigned"
            ? "assigned"
            : "none",
      pool:
        state === "assigned" && assignment
          ? writeoffPoolLabel(assignment, names)
          : state === "needs_check"
            ? "Сумма не определена"
            : state === "unassigned"
              ? assignment?.pool === "department"
                ? "Подразделение в архиве"
                : "Нужно выбрать"
              : state === "not_needed"
                ? "Не требуется"
                : "—",
    };
  };
}

function shiftMonth(month: string, delta: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 10);
}

/** Статус удержания месяца по данным страницы и последнему расчёту. */
function deductionStatusOf(
  data: WriteoffData,
  month: string,
  posted: PostedWriteoffDeduction | null,
): WriteoffDeductionStatus {
  return writeoffDeductionStatus(
    posted,
    currentWriteoffSources({
      venueId: data.venueId,
      month,
      documents: data.documents,
      assignments: data.assignments,
      departments: data.targets.departments,
    }),
  );
}

/** Значение для CSV: даты как в таблице, дроби через запятую (русский Excel). */
function csvValue(id: string, r: JournalRow): unknown {
  if (id === "date") return formatDateFull(r.date) ?? r.date;
  const v = r[id as keyof JournalRow];
  if (typeof v === "number") return String(v).replace(".", ",");
  if (id === "quantity" && typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()))
    return v.trim().replace(".", ",");
  return v;
}

/** Текст ошибки фоновой загрузки: показываем, только если это фраза для человека. */
const humanJobError = (text: string | null) =>
  text && /[а-яё]/i.test(text) && !/[{}<>]|error|exception/i.test(text)
    ? text
    : "Не удалось получить списания из Quick Resto. Сохранённые данные не изменены.";

export function WriteoffsClient({
  initial,
  initialDeduction,
  initialPending = null,
  initialActs = null,
}: {
  initial: WriteoffData;
  /** Акты Sheerly за текущий месяц с сервера; null — дочитает сам. */
  initialActs?: InitialMonthActs;
  /** Сколько актов из Sheerly ждут проведения (у того, кто проводит); null — дочитает сам. */
  initialPending?: PendingActs | null;
  /**
   * Удержание за текущий месяц, загруженное сервером: строка удержания над
   * таблицей приходит в первой разметке и не сдвигает таблицу вниз.
   */
  initialDeduction?: { month: string; visible: boolean; posted: PostedWriteoffDeduction | null };
}) {
  const router = useRouter();
  const params = useSearchParams();
  const maxMonth = `${initial.currentMonth}-01`;
  // Начальное состояние из адреса: ?month=YYYY-MM, ?act=<номер акта в Quick Resto> и
  // ?view=pending — непроведённые акты Sheerly, с самого старого месяца.
  const [start] = useState(() => {
    const view: ActsView = params.get("view") === "pending" ? "pending" : "all";
    const act = Number(params.get("act"));
    const doc =
      Number.isSafeInteger(act) && act > 0
        ? initial.documents.find((d) => d.external_id === act)
        : undefined;
    const monthParam = params.get("month");
    const fromUrl =
      monthParam && MONTH_PARAM.test(monthParam) && `${monthParam}-01` <= maxMonth
        ? `${monthParam}-01`
        : null;
    const oldest =
      view === "pending" && initialPending?.oldestAt ? zonedMonth(initialPending.oldestAt, initial.timezone) : null;
    const month = doc
      ? `${doc.business_date.slice(0, 7)}-01`
      : (fromUrl ?? oldest ?? maxMonth);
    const detail: JournalRow | null = doc
      ? (writeoffRows([doc], poolView(initial))[0] ?? null)
      : null;
    return { month, detail, view };
  });
  const [data, setData] = useState(initial),
    [month, setMonth] = useState(start.month),
    // `?pool=unassigned` — кнопка «Выбрать» на главной.
    [pool, setPool] = useState<WriteoffPoolFilter | "">(params.get("pool") === "unassigned" ? "unassigned" : ""),
    [detail, setDetail] = useState<JournalRow | null>(start.detail),
    [busy, setBusy] = useState(false),
    [exporting, setExporting] = useState(false),
    [filtersOpen, setFiltersOpen] = useState(false),
    [bulkOpen, setBulkOpen] = useState(false),
    // Последний расчёт удержания за выбранный месяц (загружается при смене месяца).
    [deduction, setDeduction] = useState<{
      month: string;
      visible: boolean;
      posted: PostedWriteoffDeduction | null;
    } | null>(() =>
      initialDeduction?.month === start.month ? initialDeduction : null,
    ),
    [deductionAttempt, setDeductionAttempt] = useState(0);
  // Панель держим смонтированной, пока она уезжает (docs/motion.md).
  const shownDetail = useExitValue(detail);
  const canAssign = data.permissions.includes("inventory.assign_writeoff_pool");
  // Снимки удержаний видит тот, кто их ставит или видит зарплату (RLS 309).
  const canSeeDeduction =
    data.permissions.includes("inventory.post_deductions") ||
    data.permissions.includes("payroll.view");
  const canOpenPayroll = data.permissions.includes("payroll.view");
  const canSync =
    data.connected && data.permissions.includes("inventory.sync_quickresto");
  const canSettings = data.permissions.includes("org.manage_venues");
  // Акты, оформленные в Sheerly, стоят в том же списке: свои видит автор, все — кто проводит.
  const canCreateActs = data.permissions.includes("stock.create_acts");
  const canPostActs = data.permissions.includes("stock.post_acts");
  const [view, setView] = useState<ActsView>(start.view);
  const monthActs = useMonthActs({
    venueId: initial.venueId,
    kind: "writeoff",
    month,
    enabled: canCreateActs || canPostActs,
    canPost: canPostActs,
    initial: initialActs,
    initialPending,
  });
  const { acts, me, pending: pendingActs, reload: reloadActs } = monthActs;
  const [openActId, setOpenActId] = useState<string | null>(null);
  const openAct = acts.find((a) => a.id === openActId) ?? null;
  const shownAct = useExitValue(openAct);
  const actSheet = useStockActSheet({
    venueId: initial.venueId,
    kind: "writeoff",
    onSaved: reloadActs,
  });
  const openNewAct = actSheet.openNew;
  // `?create=1` (быстрое действие в поиске) открывает форму один раз и убирается из адреса.
  const createRequested = params.get("create") === "1";
  useEffect(() => {
    if (!createRequested) return;
    window.history.replaceState(null, "", window.location.pathname);
    if (canCreateActs) openNewAct();
  }, [createRequested, canCreateActs, openNewAct]);
  /** После действия в карточке акта: акты месяца и сам журнал. */
  const afterActChange = async () => {
    await Promise.all([
      reloadActs(),
      loadWriteoffs(initial.venueId)
        .then(unwrapAction)
        .then(setData)
        .catch(() => {}),
    ]);
  };
  const bulkPost = useBulkPost({
    acts,
    timezone: data.timezone,
    onChanged: afterActChange,
    onFinished: () => setRowSelection({}),
  });
  const poolOf = useMemo(() => poolView(data), [data]);
  const allRows = useMemo(
    () =>
      mergeActs(
        writeoffRows(data.documents, poolOf),
        acts,
        (payer) =>
          writeoffPoolLabel(
            { venue_id: data.venueId, external_id: 0, ...payer },
            {
              departments: new Map(data.targets.departments.map((d) => [d.id, d.name])),
              employees: new Map(data.targets.employees.map((e) => [e.id, e.name])),
            },
          ),
        data.timezone,
      ),
    [data, poolOf, acts],
  );
  const st = useTableState({
    tableId: `stock-writeoffs.${data.venueId}`,
    columns: columnsConfig,
    defaultPageSize: 25,
  });
  /** Условия по самим строкам; выборка («Ждут проведения», «Мои») — отдельно: у неё свои пустые состояния. */
  const hasRowFilters = !!pool;
  const hasFilters = hasRowFilters || view !== "all";
  const searching = !!st.search.trim();
  const monthAll = useMemo(
    () => applyWriteoffConditions(allRows, month, "", ""),
    [allRows, month],
  );
  const monthRows = useMemo(() => actsViewRows(monthAll, "all", me), [monthAll, me]);
  const pendingRows = useMemo(() => actsViewRows(monthAll, "pending", me), [monthAll, me]);
  const mineRows = useMemo(() => actsViewRows(monthAll, "mine", me), [monthAll, me]);
  const rows = useMemo(
    () => applyWriteoffConditions(actsViewRows(allRows, view, me), month, pool, st.search),
    [allRows, view, me, month, pool, st.search],
  );
  // Выбор строк: «Провести» — у того, кто проводит, «Кто платит» — у того, кто разносит.
  const selectable = canAssign || canPostActs;
  const canAssignRow = (r: JournalRow) => canAssign && !!r.native && writeoffCounts(r.native);
  const canPostRow = (r: JournalRow) => canPostActs && !!r.act && canPostNow(r.act);
  const { setRowSelection } = st;
  useEffect(() => {
    setRowSelection({});
  }, [month, view, pool, st.search, setRowSelection]);
  useEffect(() => {
    if (!canSeeDeduction) return;
    // Месяц, присланный сервером, уже на экране — повторный запрос не нужен,
    // пока его не просят («Повторить»). Условие по состоянию, а не по флагу:
    // двойной запуск эффектов в StrictMode его не ломает.
    if (deductionAttempt === 0 && initialDeduction?.month === month && deduction?.month === month)
      return;
    let active = true;
    loadWriteoffDeduction(initial.venueId, month)
      .then(unwrapAction)
      .then(
        (r) =>
          active &&
          setDeduction({ month, visible: r.visible, posted: r.posted }),
      )
      // Не проверили — молчим: плашка только предупреждает, а расчёт виден в «Зарплате».
      .catch(() => active && setDeduction(null));
    return () => {
      active = false;
    };
    // `deduction` нарочно не в зависимостях: запрос — по смене месяца.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month, canSeeDeduction, initial.venueId, deductionAttempt, initialDeduction]);
  const reloadDeduction = useCallback(
    () => setDeductionAttempt((n) => n + 1),
    [],
  );
  const deductionLoaded =
    deduction && deduction.month === month && deduction.visible
      ? deduction
      : null;
  const deductionStatus = useMemo(
    () =>
      deductionLoaded
        ? deductionStatusOf(data, month, deductionLoaded.posted)
        : null,
    [deductionLoaded, data, month],
  );
  const unassigned = useMemo(
    () => applyWriteoffConditions(allRows, month, "unassigned", "").length,
    [allRows, month],
  );
  // Непроведённый акт Sheerly открывает свою карточку (провести, изменить), остальные — акт журнала.
  const openRow = useCallback((r: JournalRow) => {
    if (r.act && (!r.native || isPendingAct(r.act.status) || r.act.status === "rejected")) setOpenActId(r.act.id);
    else setDetail(r);
  }, []);
  const columns = useMemo<ColumnDef<JournalRow>[]>(() => {
    const fields: ColumnDef<JournalRow>[] = definitions.map(
      ({ id, size, min, label }) => ({
        id,
        header: label,
        size,
        minSize: min,
        enableHiding: id !== "name",
        accessorFn: (r) => r[id as keyof JournalRow] ?? undefined,
        sortUndefined: "last",
        cell: ({ row }) => {
          const r = row.original;
          switch (id) {
            case "name":
              // Настоящая кнопка в первой ячейке: акт открывается и с клавиатуры.
              return (
                <ActPreview lines={previewLines(r)} comment={r.act?.comment}>
                  <button
                    type="button"
                    className="block w-full text-left"
                    onClick={() => openRow(r)}
                  >
                    <span
                      className="block truncate font-medium transition-colors duration-200 hover:text-brand"
                      data-tip={writeoffNumber(r.name)}
                      data-tip-overflow
                    >
                      {r.name === NO_NUMBER ? r.name : writeoffNumber(r.name)}
                    </span>
                    {r.act && (
                      <span className="block whitespace-normal break-words text-xs text-muted-foreground">
                        {r.act.author.name}
                      </span>
                    )}
                    {r.issues.length > 0 && (
                      <span className="block truncate text-xs text-amber-700 dark:text-amber-400">
                        Нужна сверка
                      </span>
                    )}
                  </button>
                </ActPreview>
              );
            case "status":
              return (
                <StatusBadge tone={r.statusTone ?? writeoffStatusTone(r.status)}>
                  {r.status}
                </StatusBadge>
              );
            case "pool":
              return r.poolState === "unassigned" ? (
                <StatusBadge tone="warning">{r.pool}</StatusBadge>
              ) : (
                <span
                  className={cn(
                    "block truncate",
                    r.pool === "—" && "text-muted-foreground",
                  )}
                  data-tip={r.pool}
                  data-tip-overflow
                >
                  {r.pool}
                </span>
              );
            case "date":
              return formatDateCell(r.date) ?? "—";
            case "total":
              return <Money value={r.total} />;
            default: {
              const value = r[id as keyof JournalRow];
              const text = value == null || value === "" ? "—" : String(value);
              return (
                <span
                  className={cn(
                    "block truncate",
                    text === "—" && "text-muted-foreground",
                  )}
                  data-tip={text}
                  data-tip-overflow
                >
                  {text}
                </span>
              );
            }
          }
        },
      }),
    );
    if (!selectable) return fields;
    return [
      {
        id: "select",
        size: 44,
        minSize: 44,
        maxSize: 44,
        enableHiding: false,
        enableResizing: false,
        enableSorting: false,
        cell: ({ row }) => (
          <Checkbox
            checked={row.getIsSelected()}
            disabled={!row.getCanSelect()}
            onCheckedChange={(checked) => row.toggleSelected(checked === true)}
            aria-label={`Выбрать акт ${writeoffNumber(row.original.name)}`}
            className="align-middle"
          />
        ),
      },
      ...fields,
    ];
  }, [selectable, openRow]);
  const table = useReactTable({
    data: rows,
    columns,
    getRowId: (r) => r.id,
    state: {
      sorting: st.sorting,
      columnOrder: selectable ? ["select", ...st.columnOrder] : st.columnOrder,
      columnVisibility: { ...st.columnVisibility, name: true, select: true },
      columnSizing: st.columnSizing,
      pagination: st.pagination,
      rowSelection: st.rowSelection,
    },
    // Разносятся массово только проведённые акты (черновик — в карточке), проводятся — ждущие.
    enableRowSelection: (row) => canAssignRow(row.original) || canPostRow(row.original),
    onRowSelectionChange: setRowSelection,
    onSortingChange: st.setSorting,
    onColumnOrderChange: st.setColumnOrder,
    onColumnVisibilityChange: st.setColumnVisibility,
    onColumnSizingChange: st.setColumnSizing,
    onPaginationChange: st.setPagination,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    autoResetPageIndex: false,
    columnResizeMode: "onChange",
  });
  const firstPage = () => st.setPagination((p) => ({ ...p, pageIndex: 0 }));
  const pageCount = Math.max(1, Math.ceil(rows.length / st.pagination.pageSize));
  const { pagination, setPagination } = st;
  useEffect(() => {
    if (pagination.pageIndex >= pageCount)
      setPagination((p) => ({ ...p, pageIndex: pageCount - 1 }));
  }, [pageCount, pagination.pageIndex, setPagination]);
  const changeSorting = (next: SortingState) => {
    st.setSorting(next);
    firstPage();
  };
  const resetConditions = () => {
    setView("all");
    setPool("");
    st.setSearch("");
    st.setSorting([]);
    firstPage();
  };

  const job = data.jobs.find((j) => j.month.startsWith(month.slice(0, 7)));
  // Ошибка — не ожидание: без спиннера.
  const pending = !!job && (job.state === "pending" || job.state === "running");
  // Опрос: при загрузке — раз в 10 с; после ошибки сервер повторяет сам,
  // поэтому опрашиваем реже — раз в 60 с, чтобы увидеть результат повтора.
  const pollMs = pending ? 10000 : job?.state === "error" ? 60000 : null;
  useEffect(() => {
    if (!pollMs) return;
    let active = true;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible")
        void loadWriteoffs(initial.venueId)
          .then(unwrapAction)
          .then((d) => active && setData(d))
          .catch(() => {});
    }, pollMs);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [pollMs, initial.venueId]);

  function changeMonth(next: string) {
    setMonth(next);
    setDetail(null);
    setOpenActId(null);
    firstPage();
  }
  async function refresh() {
    setBusy(true);
    try {
      setData(
        unwrapAction(await requestWriteoffs(data.venueId, month.slice(0, 7))),
      );
      toast.success("Загружаем акты из Quick Resto. Они появятся в списке сами.");
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : "Не удалось обновить списания",
      );
    } finally {
      setBusy(false);
    }
  }
  async function assign(
    row: JournalRow,
    to: WriteoffPoolAssignment["pool"] | null,
    key: string | null,
  ): Promise<WriteoffPoolAssignment | null> {
    if (!row.native) return null;
    const { mark, notice } = unwrapAction(
      await assignWriteoffPool(data.venueId, row.native.external_id, to, key),
    );
    const own = writeoffPoolKey(row.native.venue_id, row.native.external_id);
    const replace = (list: WriteoffPoolAssignment[]) => [
      ...list.filter((m) => writeoffPoolKey(m.venue_id, m.external_id) !== own),
      ...(mark ? [mark] : []),
    ];
    setData((d) => ({ ...d, assignments: replace(d.assignments) }));
    afterAssign(
      replace(data.assignments),
      [`${row.native.business_date.slice(0, 7)}-01`],
      notice,
    );
    return mark;
  }
  /**
   * После смены плательщика: результат автопересчёта (если включён) не теряем,
   * а если пересчёт ручной и месяц уже посчитан - сразу говорим, что его нужно
   * пересчитать. Встроенное предупреждение над таблицей появится само.
   */
  function afterAssign(
    next: WriteoffPoolAssignment[],
    months: string[],
    notice: string | null,
  ) {
    if (notice) toast.message(notice);
    if (notice || data.autopost) {
      reloadDeduction();
      return;
    }
    const posted = deductionLoaded?.posted;
    if (!posted || posted.reversedAt || !months.includes(month)) return;
    const after = deductionStatusOf({ ...data, assignments: next }, month, posted);
    if (after.state !== "stale") return;
    toast.warning(
      `Удержание за ${writeoffMonthName(month)} уже посчитано. Пересчитайте месяц в «Зарплате»`,
      canOpenPayroll
        ? {
            action: {
              label: "Открыть",
              onClick: () => router.push(payrollMonthHref(month)),
            },
          }
        : undefined,
    );
  }
  async function assignBulk(to: WriteoffPoolAssignment["pool"], key: string | null) {
    const docs = assignRows.flatMap((r) => (r.native ? [r.native] : []));
    const r = unwrapAction(
      await assignWriteoffPoolBulk(
        data.venueId,
        docs.map((d) => d.external_id),
        to,
        key,
      ),
    );
    // Пометки выбранных актов - как их вернул сервер после записи.
    const touched = new Set(
      docs.map((d) => writeoffPoolKey(d.venue_id, d.external_id)),
    );
    const replace = (list: WriteoffPoolAssignment[]) => [
      ...list.filter(
        (m) => !touched.has(writeoffPoolKey(m.venue_id, m.external_id)),
      ),
      ...r.marks,
    ];
    setData((d) => ({ ...d, assignments: replace(d.assignments) }));
    setRowSelection({});
    setBulkOpen(false);
    const summary = writeoffBulkSummary(r);
    (r.applied > 0 ? toast.success : toast.message)(summary.title, {
      description: summary.description ?? undefined,
    });
    afterAssign(replace(data.assignments), r.months, r.notice);
  }
  async function download() {
    setExporting(true);
    try {
      const fresh = unwrapAction(await loadWriteoffs(data.venueId)),
        // Акты Sheerly — с экрана: журнал перечитан, а они обновляются своим запросом.
        byId = new Map<string, JournalRow>([
          ...allRows.filter((r) => !r.native).map((r) => [r.id, r] as const),
          ...mergeActs(writeoffRows(fresh.documents, poolView(fresh)), acts, () => "", fresh.timezone)
            .filter((r) => r.native)
            .map((r) => [r.id, r] as const),
        ]);
      const freshRows = applyWriteoffConditions(
        actsViewRows([...byId.values()], view, me),
        month,
        pool,
        st.search,
      );
      const unchanged =
        freshRows.length === rows.length &&
        freshRows.every((r) => {
          const old = rows.find((o) => o.id === r.id);
          return (
            old &&
            r.pool === old.pool &&
            r.native?.source_hash === old.native?.source_hash &&
            r.native?.missing_at === old.native?.missing_at
          );
        });
      if (!unchanged) {
        setData(fresh);
        throw new Error(
          "Данные обновились. Проверьте таблицу и повторите экспорт",
        );
      }
      const visible = table.getVisibleLeafColumns();
      const lines: unknown[][] = [visible.map((c) => labels[c.id])];
      // Все строки с условиями и сортировкой, а не только текущая страница.
      for (const old of table.getPrePaginationRowModel().rows) {
        const r = byId.get(old.id);
        if (!r) throw new Error("Данные изменились. Обновите таблицу");
        lines.push(visible.map((c) => csvValue(c.id, r)));
      }
      const url = URL.createObjectURL(
        new Blob(
          ["﻿" + lines.map((r) => r.map(csvCell).join(";")).join("\r\n")],
          { type: "text/csv;charset=utf-8;" },
        ),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = `Списания-${month.slice(0, 7)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : "Не удалось выгрузить списания",
      );
    } finally {
      setExporting(false);
    }
  }

  const selectedRows = table
    .getSelectedRowModel()
    .rows.map((row) => row.original);
  const assignRows = selectedRows.filter(canAssignRow);
  const postRows = selectedRows.filter(canPostRow);
  /** Кнопка берёт не всё выбранное — пишем, сколько именно. */
  const partly = (n: number) => (n < selectedRows.length ? ` · ${n}` : "");
  const firstDataColumn = table
    .getVisibleLeafColumns()
    .find((c) => c.id !== "select")?.id;
  const deductionWarning =
    deductionStatus && deductionStatus.state !== "not_posted"
      ? data.autopost
        ? `Удержание за ${writeoffMonthName(month)} уже посчитано: после сохранения оно пересчитается само.`
        : `Удержание за ${writeoffMonthName(month)} уже посчитано: после сохранения пересчитайте месяц в «Зарплате».`
      : null;
  const sum = writeoffTotal(rows);

  const createActButton = canCreateActs ? <AddActButton onClick={openNewAct} /> : null;
  const header = (
    <TablePageHeader
      title="Акты списаний"
      count={
        hasFilters || searching
            ? `${rows.length} из ${monthRows.length}`
            : monthRows.length
      }
      period={
          <PeriodStepper
            previous="Предыдущий месяц"
            next="Следующий месяц"
            previousDisabled={month <= MIN_MONTH}
            nextDisabled={month >= maxMonth}
            onPrevious={() => changeMonth(shiftMonth(month, -1))}
            onNext={() => changeMonth(shiftMonth(month, 1))}
          >
            <MonthPicker
              variant="period"
              prefix=""
              ariaLabel="Месяц списаний"
              value={month}
              min={MIN_MONTH}
              max={maxMonth}
              onChange={changeMonth}
            />
          </PeriodStepper>
      }
      actions={
          <TableControls
            primaryActions={createActButton}
            search={{
              value: st.search,
              onChange: (v) => {
                st.setSearch(v);
                firstPage();
              },
              open: st.searchOpen,
              onOpenChange: st.setSearchOpen,
              placeholder: "Акт, товар или сотрудник",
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
                  fields={[...sortable]}
                  labels={labels}
                />
              ),
            }}
            columns={{
              content: (
                <TableColumnManager
                  columns={st.columnOrder.flatMap((id) => {
                    const c = table.getColumn(id);
                    return c
                      ? [
                          {
                            id,
                            label: labels[id],
                            visible: c.getIsVisible(),
                            canHide: c.getCanHide(),
                          },
                        ]
                      : [];
                  })}
                  onVisibilityChange={(id, v) =>
                    table.getColumn(id)?.toggleVisibility(v)
                  }
                  onMoveColumn={(a, b) =>
                    st.setColumnOrder((o) =>
                      arrayMove(o, o.indexOf(a), o.indexOf(b)),
                    )
                  }
                  onReset={st.resetColumns}
                />
              ),
            }}
            exportAction={{
              label: "Экспорт CSV",
              onClick: () => void download(),
              disabled: !rows.length,
              loading: exporting,
            }}
            secondaryActions={
              <>
                {canSync && (
                  <TableIconButton
                    label={
                      !pending
                        ? "Загрузить новые акты из Quick Resto"
                        : job?.total
                          ? `Загружаем акты из Quick Resto: ${job.cursor} из ${job.total}`
                          : "Загружаем акты из Quick Resto"
                    }
                    disabled={busy || pending}
                    onClick={() => void refresh()}
                  >
                    <RefreshCw className={cn((busy || pending) && "animate-spin")} />
                  </TableIconButton>
                )}
                {canSettings && (
                  <TableIconButton
                    label="Настройки списаний"
                    onClick={() =>
                      router.push(`/org/venues/${data.venueId}?tab=inventory`)
                    }
                  >
                    <Settings />
                  </TableIconButton>
                )}
              </>
            }
          />
      }
    />
  );

  function chooseView(next: ActsView) {
    setView(next);
    firstPage();
  }

  const conditions = (
    <TableConditions
      label="Условия списка списаний"
      open={filtersOpen}
      hasFilters={hasFilters}
      sorting={st.sorting}
      onSortingChange={changeSorting}
      sortFields={[...sortable]}
      sortLabels={labels}
      search={st.search}
      onSearchClear={() => {
        st.setSearch("");
        firstPage();
      }}
      onReset={resetConditions}
    >
      {(canCreateActs || canPostActs) && (filtersOpen || view !== "all") && (
        <TableFilterChip
          label="Акты"
          value={view === "all" ? "" : view}
          onChange={(v) => chooseView((v || "all") as ActsView)}
          options={actsViewOptions({
            canPost: canPostActs,
            canCreate: canCreateActs,
            pending: pendingRows.length,
            mine: mineRows.length,
          })}
        />
      )}
      {(filtersOpen || pool) && (
        <TableFilterChip
          label="Кто платит"
          value={pool}
          onChange={(v) => {
            setPool(v as WriteoffPoolFilter | "");
            firstPage();
          }}
          options={[
            { value: "", label: "Любой плательщик" },
            { value: "unassigned", label: "Нужно выбрать" },
            { value: "shared", label: "Вся команда" },
            { value: "department", label: "Подразделение" },
            { value: "personal", label: "Один сотрудник" },
            { value: "excluded", label: "Не удерживать" },
          ]}
        />
      )}
    </TableConditions>
  );

  const refreshButton = (label: string) => (
    <Button className="min-w-32" disabled={busy}
      onClick={() => void refresh()}
    >
      {busy ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
      {busy ? "Запрашиваем…" : label}
    </Button>
  );

  // Напоминаем об удержании, только когда посчитанное устарело: «не посчитано» — обычное дело
  // посреди месяца, а итог виден в «Зарплате».
  const deductionLine = deductionStatus?.state === "stale" && (
    <WriteoffDeductionLine
      month={month}
      status={deductionStatus}
      timezone={data.timezone}
      canOpenPayroll={canOpenPayroll}
    />
  );
  const pendingDetail = pendingActs
    ? stockActsOldestDetail(pendingActs.oldestAt, new Date(), data.timezone)
    : null;
  const notices = (
    <>
      {/* Самые старые уже на экране: про остальные месяцы напомним, когда проведут эти. */}
      {pendingActs && pendingActs.count > 0 && !(view === "pending" && pendingRows.length > 0) && (
        <div
          role="status"
          className="flex flex-col gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm sm:flex-row sm:items-center sm:justify-between"
        >
          <p>
            {stockActsTitle(pendingActs.count, "writeoff")}.{pendingDetail ? ` ${pendingDetail}.` : ""}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={() => {
              if (pendingActs.oldestAt) changeMonth(zonedMonth(pendingActs.oldestAt, data.timezone));
              chooseView("pending");
            }}
          >
            Показать
          </Button>
        </div>
      )}
      {view === "all" && deductionLine}
      {view === "all" && unassigned > 0 && (
        <div
          role="status"
          className="flex flex-col gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm sm:flex-row sm:items-center sm:justify-between"
        >
          <p>
            Не выбрано, кто платит: {countRu(unassigned, "акт", "акта", "актов")}. Без
            этого удержание за месяц не посчитать.
          </p>
          {pool !== "unassigned" && (
            <Button
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={() => {
                setPool("unassigned");
                firstPage();
              }}
            >
              Показать
            </Button>
          )}
        </div>
      )}
      {job?.state === "error" && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm sm:flex-row sm:items-center sm:justify-between"
        >
          <p>{humanJobError(job.last_error)}</p>
          {canSync && (
            <Button
              variant="outline"
              size="sm"
              className="shrink-0"
              disabled={busy}
              onClick={() => void refresh()}
            >
              Повторить
            </Button>
          )}
        </div>
      )}
    </>
  );

  const metrics = (
    <MetricStrip label="Итоги за месяц">
      <Metric
        primary
        label="Проведённые акты"
        value={<AnimatedMoney value={sum.total === 0 ? 0 : sum.value} />}
        hint={
          sum.total === 0
            ? "Проведённых актов нет"
            : sum.value === null
              ? "Quick Resto не передал суммы актов"
              : sum.known < sum.total
                ? `Сумма есть у ${sum.known} из ${countRu(sum.total, "акта", "актов", "актов")}`
                : "Без черновиков"
        }
      />
      <Metric label="Актов" value={<AnimatedNumber value={rows.length} />} />
      <Metric
        label="Проведено"
        value={<AnimatedNumber value={rows.filter((r) => r.status === "Проведён").length} />}
      />
      <Metric
        label="Без плательщика"
        value={<AnimatedNumber value={unassigned} />}
        hint={unassigned > 0 ? "Удержание не посчитать" : undefined}
      />
    </MetricStrip>
  );

  const actsLoading = monthActs.state.kind === "loading";
  const empty =
    view !== "all" && !hasRowFilters && !searching ? (
      actsLoading ? null : view === "pending" ? (
        <EmptyState
          icon={ClipboardList}
          title="За этот месяц всё проведено"
          description="Новые списания сотрудников появятся здесь"
        />
      ) : (
        <EmptyState
          icon={ClipboardList}
          title="За этот месяц ваших актов нет"
          description="Здесь списания, которые вы оформили в Sheerly"
        />
      )
    ) : monthRows.length > 0 ? (
      <EmptyState
        icon={SearchX}
        title="Ничего не найдено"
        description="Измените условия поиска или сбросьте фильтры"
        action={
          <Button variant="outline" onClick={resetConditions}>
            Сбросить поиск и фильтры
          </Button>
        }
      />
    ) : pending ? (
      <EmptyState
        icon={RefreshCw}
        title="Получаем списания из Quick Resto"
        description="Можно продолжить работу: журнал обновится автоматически"
      />
    ) : !data.connected ? (
      <EmptyState
        icon={ClipboardList}
        title="За этот месяц актов нет"
        description="Quick Resto не подключён к заведению. Обратитесь к владельцу аккаунта"
      />
    ) : !canSync ? (
      <EmptyState
        icon={ClipboardList}
        title="За этот месяц актов нет"
        description="Обновить список может сотрудник с правом синхронизации"
      />
    ) : (
      <EmptyState
        icon={ClipboardList}
        title="За этот месяц актов нет"
        description="Запросите акты за месяц из Quick Resto"
        action={refreshButton("Загрузить новые акты из Quick Resto")}
      />
    );

  const body = (
    <div className="space-y-4">
      {notices}
      {monthActs.state.kind === "error" && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm sm:flex-row sm:items-center sm:justify-between"
        >
          <p>{monthActs.state.message}</p>
          <Button variant="outline" size="sm" className="shrink-0" onClick={() => void reloadActs()}>
            Повторить
          </Button>
        </div>
      )}
      {rows.length ? (
        <>
          {/* Итоги — про все списания месяца: при выборке они только путали бы. */}
          {view === "all" && <div className="motion-rise">{metrics}</div>}
          <DataTable
            table={table}
            label="Журнал списаний"
            labels={labels}
            onColumnSizingChange={st.setColumnSizing}
            sorting={st.sorting}
            onSortingChange={changeSorting}
            sortable={sortable}
            numeric={["total", "quantity"]}
            onRowClick={(row) => openRow(row.original)}
            empty={null}
            controlColumns={["select"]}
            renderControlHeader={() => (
              <Checkbox
                checked={
                  table.getIsAllPageRowsSelected() ||
                  (table.getIsSomePageRowsSelected() && "indeterminate")
                }
                onCheckedChange={(checked) =>
                  table.toggleAllPageRowsSelected(checked === true)
                }
                disabled={!table.getRowModel().rows.some((r) => r.getCanSelect())}
                aria-label="Выбрать все акты на странице"
                className="align-middle"
              />
            )}
            totals={{
              // «Итого» - в первом столбце данных, а не в столбце выбора.
              ...(selectable ? { select: "" } : {}),
              ...(firstDataColumn && firstDataColumn !== "total"
                ? { [firstDataColumn]: "Итого" }
                : {}),
              total: <Money value={sum.total === 0 ? 0 : sum.value} />,
            }}
            mobile={{
              label: "Карточки списаний",
              nameColumn: "name",
              statusColumn: "status",
              row: (r) => ({
                title: r.reason && r.reason !== "—" ? r.reason : `Акт ${writeoffNumber(r.name)}`,
                value: <Money value={r.total} />,
                meta: [
                  formatDayMonthShort(r.date),
                  r.poolState === "assigned" ? r.pool : null,
                  r.act?.author.name,
                ],
                status: <StatusBadge tone={r.statusTone ?? writeoffStatusTone(r.status)}>{r.status}</StatusBadge>,
                badges:
                  r.poolState === "unassigned" || r.issues.length > 0 ? (
                    <>
                      {r.poolState === "unassigned" ? <StatusBadge tone="warning">{r.pool}</StatusBadge> : null}
                      {r.issues.length > 0 ? <StatusBadge tone="warning">Нужна сверка</StatusBadge> : null}
                    </>
                  ) : null,
              }),
              selection: selectable ? (
                <label className="flex min-h-10 items-center gap-3 text-sm text-muted-foreground">
                  <Checkbox
                    checked={
                      table.getIsAllPageRowsSelected() ||
                      (table.getIsSomePageRowsSelected() && "indeterminate")
                    }
                    onCheckedChange={(checked) =>
                      table.toggleAllPageRowsSelected(checked === true)
                    }
                    disabled={
                      !table.getRowModel().rows.some((r) => r.getCanSelect())
                    }
                    aria-label="Выбрать все акты на странице"
                  />
                  Выбрать все на странице
                </label>
              ) : null,
            }}
          />
          <TablePagination
            pageIndex={Math.min(st.pagination.pageIndex, pageCount - 1)}
            pageSize={st.pagination.pageSize}
            total={rows.length}
            onPageChange={(pageIndex) =>
              st.setPagination((p) => ({ ...p, pageIndex }))
            }
            onPageSizeChange={(pageSize) =>
              st.setPagination({ pageSize, pageIndex: 0 })
            }
          />
        </>
      ) : (
        empty
      )}
    </div>
  );

  return (
    <PageFrame
      className={cn("space-y-4", selectedRows.length > 0 && "pb-28 md:pb-24")}
    >
      <Breadcrumbs items={[{ label: "Документы" }, { label: "Акты списаний" }]} />
      {header}
      {conditions}
      {body}
      {actSheet.sheet}
      {bulkPost.dialog}
      {shownAct && (
        <ActCard
          key={shownAct.id}
          open={!!openAct}
          card={openAct ?? shownAct}
          targets={data.targets}
          canAssign={canAssign}
          canPost={canPostActs}
          own={shownAct.author.id === me}
          timezone={data.timezone}
          onClose={() => setOpenActId(null)}
          onEdit={actSheet.openEdit}
          onChanged={afterActChange}
        />
      )}
      {shownDetail && (
        <WriteoffDrawer
          key={shownDetail.id}
          open={!!detail}
          row={allRows.find((r) => r.id === shownDetail.id) ?? shownDetail}
          data={data}
          canAssign={canAssign}
          onAssign={assign}
          onOpenAct={() => {
            const id = shownDetail.act?.id;
            setDetail(null);
            if (id) setOpenActId(id);
          }}
          onClose={() => setDetail(null)}
        />
      )}
      {selectable && (
        <>
          <TableBulkBar
            floating
            selectedCount={selectedRows.length}
            onClear={() => setRowSelection({})}
            actions={
              <>
                {assignRows.length > 0 && (
                  <Button variant="ghost" size="sm" onClick={() => setBulkOpen(true)}>
                    <Users />
                    Кто платит{partly(assignRows.length)}
                  </Button>
                )}
                {postRows.length > 0 && (
                  <Button size="sm" onClick={() => bulkPost.start(postRows.flatMap((r) => (r.act ? [r.act.id] : [])))}>
                    <CheckCheck />
                    Провести{partly(postRows.length)}
                  </Button>
                )}
              </>
            }
          />
          <BulkPoolDialog
            open={bulkOpen && assignRows.length > 0}
            count={assignRows.length}
            reassigned={assignRows.filter((r) => r.assignment).length}
            monthName={writeoffMonthName(month)}
            deductionWarning={deductionWarning}
            targets={data.targets}
            onOpenChange={setBulkOpen}
            onConfirm={assignBulk}
          />
        </>
      )}
    </PageFrame>
  );
}
