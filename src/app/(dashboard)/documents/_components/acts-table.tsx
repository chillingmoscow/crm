"use client";

import { useEffect, useMemo } from "react";
import {
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import { CheckCheck } from "lucide-react";

import { DataTable, TableBulkBar, TablePagination, useTableState } from "@/components/shared/table";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatDateCell, formatDayMonthShort } from "@/lib/format/date";
import { docNumber } from "@/lib/format/number";
import type { StockActCard } from "@/lib/stock/acts/card";
import { actStatusView, type SheetKind } from "@/lib/stock/acts/form";
import { canPostNow } from "@/lib/stock/acts/pending";
import { formatSmall, isActInProgress } from "@/lib/stock/acts/processing";
import { ActPreview } from "./act-preview";

const MAX_NAMES = 3;

const COLUMNS = [
  { id: "date", label: "Дата", size: 108, min: 84 },
  { id: "number", label: "Акт", size: 150, min: 120 },
  { id: "author", label: "Кто оформил", size: 200, min: 130 },
  { id: "reason", label: "Причина", size: 180, min: 130 },
  { id: "items", label: "Наименование", size: 420, min: 200 },
  { id: "status", label: "Статус", size: 240, min: 225 },
] as const;
const SORT_FIELDS = ["date", "number", "author", "status"];

/** Что в акте: у переработки важно, что получилось, — табаков в ней десятки. */
function itemNames(card: StockActCard): string[] {
  return card.processing
    ? card.processing.results.map((r) => `${r.name} — ${formatSmall(r.quantity, r.unitName)}`)
    : card.lines.map((l) => l.name);
}
function itemsText(card: StockActCard): string {
  const names = itemNames(card);
  return names.length > MAX_NAMES
    ? `${names.slice(0, MAX_NAMES).join(", ")} и ещё ${names.length - MAX_NAMES}`
    : names.join(", ");
}
const numberText = (card: StockActCard) =>
  card.qrNumbers.length > 0 ? card.qrNumbers.map(docNumber).join(", ") : "Без номера";

function ActStatus({ card }: { card: StockActCard }) {
  const view = actStatusView(card.status, isActInProgress(card));
  return view ? <StatusBadge tone={view.tone}>{view.label}</StatusBadge> : null;
}

/** Таблица актов Sheerly у того, кто проводит: сортировка, страницы и выбор ждущих проведения. */
export function useActsTable({
  kind,
  venueId,
  acts,
  timezone,
  onOpen,
  resetKey,
}: {
  kind: SheetKind;
  venueId: string;
  acts: StockActCard[];
  timezone: string;
  onOpen: (id: string) => void;
  /** Другой месяц или выборка: выделение снимается, страница — первая. */
  resetKey: string;
}) {
  // Причина есть только у списания.
  const definitions = useMemo(() => COLUMNS.filter((c) => c.id !== "reason" || kind === "writeoff"), [kind]);
  const labels = useMemo<Record<string, string>>(
    () => Object.fromEntries(definitions.map((c) => [c.id, c.label])),
    [definitions],
  );
  const config = useMemo(() => definitions.map((c) => ({ id: c.id, defaultSize: c.size })), [definitions]);
  const st = useTableState({ tableId: `stock-acts-${kind}.${venueId}`, columns: config, defaultPageSize: 25 });
  const { setRowSelection, setPagination, setSorting } = st;
  useEffect(() => {
    setRowSelection({});
    setPagination((p) => ({ ...p, pageIndex: 0 }));
  }, [resetKey, setRowSelection, setPagination]);

  const columns = useMemo<ColumnDef<StockActCard>[]>(
    () => [
      {
        id: "select",
        size: 44,
        minSize: 44,
        maxSize: 44,
        enableResizing: false,
        enableSorting: false,
        cell: ({ row }) => (
          <Checkbox
            checked={row.getIsSelected()}
            disabled={!row.getCanSelect()}
            onCheckedChange={(checked) => row.toggleSelected(checked === true)}
            aria-label={`Выбрать акт ${numberText(row.original)}`}
            className="align-middle"
          />
        ),
      },
      ...definitions.map(({ id, size, min, label }): ColumnDef<StockActCard> => ({
        id,
        header: label,
        size,
        minSize: min,
        accessorFn: (card) => {
          switch (id) {
            case "date":
              return card.occurredAt;
            case "number":
              return card.qrNumbers.join(", ") || undefined;
            case "author":
              return card.author.name;
            case "reason":
              return card.reason ?? undefined;
            case "items":
              return itemsText(card);
            case "status":
              return actStatusView(card.status, isActInProgress(card))?.label;
          }
        },
        sortUndefined: "last",
        cell: ({ row }) => {
          const card = row.original;
          switch (id) {
            case "date":
              return formatDateCell(card.occurredAt, timezone) ?? "—";
            case "number":
              // Настоящая кнопка: акт открывается и с клавиатуры.
              return (
                <ActPreview
                  comment={card.comment}
                  lines={card.lines.map((l) => ({
                    id: l.id,
                    name: l.name,
                    unit: l.unitName,
                    quantity: l.quantity,
                    text: card.processing ? formatSmall(l.quantity, l.unitName) : undefined,
                  }))}
                >
                  <button
                    type="button"
                    className="block w-full whitespace-normal break-words text-left font-medium transition-colors duration-200 hover:text-brand"
                    onClick={() => onOpen(card.id)}
                  >
                    {numberText(card)}
                  </button>
                </ActPreview>
              );
            case "author":
              return <span className="block whitespace-normal break-words">{card.author.name}</span>;
            case "reason":
              return <span className="block whitespace-normal break-words">{card.reason ?? "—"}</span>;
            case "items":
              return <span className="block whitespace-normal break-words">{itemsText(card)}</span>;
            case "status":
              return <ActStatus card={card} />;
          }
        },
      })),
    ],
    [definitions, timezone, onOpen],
  );
  const table = useReactTable({
    data: acts,
    columns,
    getRowId: (card) => card.id,
    state: {
      sorting: st.sorting,
      columnOrder: ["select", ...st.columnOrder],
      columnSizing: st.columnSizing,
      pagination: st.pagination,
      rowSelection: st.rowSelection,
    },
    enableRowSelection: (row) => canPostNow(row.original),
    onRowSelectionChange: setRowSelection,
    onSortingChange: setSorting,
    onColumnSizingChange: st.setColumnSizing,
    onPaginationChange: setPagination,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    autoResetPageIndex: false,
    columnResizeMode: "onChange",
  });
  const { pageIndex, pageSize } = st.pagination;
  const pageCount = Math.max(1, Math.ceil(acts.length / pageSize));
  useEffect(() => {
    if (pageIndex >= pageCount) setPagination((p) => ({ ...p, pageIndex: pageCount - 1 }));
  }, [pageCount, pageIndex, setPagination]);

  // Акт провели или он пропал из выборки — выбранным он больше не считается.
  const selected = table
    .getSelectedRowModel()
    .rows.map((r) => r.original)
    .filter(canPostNow);
  return {
    table,
    labels,
    timezone,
    total: acts.length,
    pagination: { pageIndex: Math.min(pageIndex, pageCount - 1), pageSize },
    setPagination,
    setColumnSizing: st.setColumnSizing,
    sorting: st.sorting,
    setSorting: (next: SortingState) => {
      setSorting(next);
      setPagination((p) => ({ ...p, pageIndex: 0 }));
    },
    sortFields: SORT_FIELDS,
    selectedIds: selected.map((a) => a.id),
    selectedCount: selected.length,
    clearSelection: () => setRowSelection({}),
    onOpen,
  };
}

export function ActsTable({
  list,
  label,
  onPost,
}: {
  list: ReturnType<typeof useActsTable>;
  label: string;
  onPost: (ids: string[]) => void;
}) {
  const { table, labels, timezone } = list;
  const selectAll = (className?: string) => (
    <Checkbox
      checked={table.getIsAllPageRowsSelected() || (table.getIsSomePageRowsSelected() && "indeterminate")}
      onCheckedChange={(checked) => table.toggleAllPageRowsSelected(checked === true)}
      disabled={!table.getRowModel().rows.some((r) => r.getCanSelect())}
      aria-label="Выбрать все ждущие проведения на странице"
      className={className}
    />
  );
  return (
    <>
      <DataTable
        table={table}
        label={label}
        labels={labels}
        onColumnSizingChange={list.setColumnSizing}
        sorting={list.sorting}
        onSortingChange={list.setSorting}
        sortable={list.sortFields}
        onRowClick={(row) => list.onOpen(row.original.id)}
        empty={null}
        controlColumns={["select"]}
        renderControlHeader={() => selectAll("align-middle")}
        mobile={{
          nameColumn: "number",
          statusColumn: "status",
          row: (card) => ({
            title: itemsText(card),
            meta: [formatDayMonthShort(card.occurredAt, new Date(), timezone), card.author.name, card.reason],
            status: <ActStatus card={card} />,
          }),
          selection: table.getRowModel().rows.some((r) => r.getCanSelect()) ? (
            <label className="flex min-h-10 items-center gap-3 text-sm text-muted-foreground">
              {selectAll()}
              Выбрать все ждущие проведения
            </label>
          ) : null,
        }}
      />
      <TablePagination
        pageIndex={list.pagination.pageIndex}
        pageSize={list.pagination.pageSize}
        total={list.total}
        onPageChange={(pageIndex) => list.setPagination((p) => ({ ...p, pageIndex }))}
        onPageSizeChange={(pageSize) => list.setPagination({ pageSize, pageIndex: 0 })}
      />
      <TableBulkBar
        floating
        selectedCount={list.selectedCount}
        onClear={list.clearSelection}
        actions={
          <Button size="sm" onClick={() => onPost(list.selectedIds)}>
            <CheckCheck />
            Провести
          </Button>
        }
      />
    </>
  );
}
