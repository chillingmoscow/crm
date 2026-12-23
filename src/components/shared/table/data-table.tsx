"use client";

import { Fragment, type MouseEvent, type ReactNode } from "react";
import {
  flexRender,
  type Header,
  type OnChangeFn,
  type ColumnSizingState,
  type Row,
  type SortingState,
  type Table,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp } from "lucide-react";

import { cn } from "@/lib/utils";
import { groupConsecutiveRows } from "./group-rows";
import { isRowNavigationClick } from "./row-click";
import { ResizableTableHead } from "./table-head";
import { TableMobileCards } from "./table-mobile-cards";
import type { TableMobileRowContent } from "./table-mobile-row";
import { useTableColumnResize } from "./use-table-column-resize";
import styles from "./data-table.module.css";

/**
 * Клик по заголовку: пусто → по возрастанию → по убыванию → убрать.
 * Остальные сортировки сохраняются: клик добавляет уровень, а не заменяет.
 */
export function cycleHeaderSort(
  sorting: SortingState,
  id: string,
): SortingState {
  const current = sorting.find((s) => s.id === id);
  if (!current) return [...sorting, { id, desc: false }];
  if (!current.desc)
    return sorting.map((s) => (s.id === id ? { ...s, desc: true } : s));
  return sorting.filter((s) => s.id !== id);
}

/**
 * Подзаголовки групп внутри таблицы. Строки должны уже идти по порядку: подряд
 * идущие строки с одним ключом — одна группа (сортировку и страницы таблица
 * не трогает). Подзаголовок — строка во всю ширину над группой; на телефоне —
 * заголовок над её карточками.
 */
export type DataTableGroups<T> = {
  key: (row: T) => string;
  header: (rows: T[], key: string) => ReactNode;
};

type MobileCardsConfig<T> = {
  /** Подпись секции карточек для скринридера. */
  label?: string;
  /** Строка над карточками: «Выбрать все на странице». */
  selection?: ReactNode;
  nameColumn: string;
  photoColumn?: string;
  roleColumn?: string;
  statusColumn?: string;
  actionsPlacement?: "header" | "footer";
  /**
   * Строка в две линии вместо карточки — так выглядят все списки. Карточка остаётся
   * там, где вложенные элементы нужны прямо в списке.
   */
  row?: (row: T) => TableMobileRowContent;
  /** Для `row`: открывается ли строка; закрытая раскрывает остальные поля на месте. */
  canOpen?: (row: T) => boolean;
  /** Нажатие на строку на телефоне, если оно не то же, что `onRowClick` в таблице. */
  onOpen?: (row: Row<T>) => void;
  /** Группы только на телефоне: дата в заголовке вместо повтора в каждой строке. */
  groups?: DataTableGroups<T>;
};

/**
 * Единый каркас таблицы списка (design-system § «Страница-список и таблица»):
 * карточка `border bg-card` с радиусом 8, шапка 44px 12/500 закреплена к окну,
 * строки 60px 14/20 с отступом 12, ширины долями без горизонтальной прокрутки,
 * на телефоне — карточки. Состояние (сортировка, столбцы, страница) живёт в
 * `useTableState` у вызывающего; здесь только отрисовка.
 */
export function DataTable<T>({
  table,
  label,
  labels,
  onColumnSizingChange,
  sorting,
  onSortingChange,
  sortable,
  numeric = [],
  controlColumns = ["select", "actions"],
  stickyControls = false,
  renderControlHeader,
  onRowClick,
  onRowContextMenu,
  rowClassName,
  empty,
  totals,
  groups,
  mobile,
}: {
  table: Table<T>;
  /** Доступное имя таблицы. */
  label: string;
  /** Подписи столбцов: заголовки в карточках на телефоне. */
  labels: Record<string, string>;
  onColumnSizingChange: OnChangeFn<ColumnSizingState>;
  sorting?: SortingState;
  onSortingChange?: (next: SortingState) => void;
  /** Столбцы, сортируемые кликом по заголовку. */
  sortable?: ReadonlySet<string> | readonly string[];
  /** Числа и суммы: вправо, `tabular-nums`, заголовок тоже вправо. */
  numeric?: readonly string[];
  /** Служебные столбцы без сортировки и ресайза. */
  controlColumns?: readonly string[];
  /**
   * Последний служебный столбец (обычно «⋯») закреплён справа: при широких столбцах и
   * горизонтальной прокрутке меню строки остаётся видно, с тенью-разделителем.
   */
  stickyControls?: boolean;
  /** Шапка служебного столбца: обычно флажок «выбрать все». */
  renderControlHeader?: (header: Header<T, unknown>) => ReactNode;
  /** Кликается вся строка; первая ячейка должна сама содержать ссылку или кнопку. */
  onRowClick?: (row: Row<T>) => void;
  /** Правый клик по строке: меню действий (`preventDefault` — на вызывающем). */
  onRowContextMenu?: (row: Row<T>, event: MouseEvent<HTMLTableRowElement>) => void;
  rowClassName?: (row: Row<T>) => string | undefined;
  /** Текст или блок вместо строк, когда строк нет. */
  empty: ReactNode;
  /** Строка итогов по видимым столбцам: значения по id столбца. */
  totals?: Partial<Record<string, ReactNode>>;
  /** Подзаголовки групп (см. `DataTableGroups`). */
  groups?: DataTableGroups<T>;
  /** Карточки на телефоне (до 640px): таблица там скрыта, поэтому они обязательны. */
  mobile: MobileCardsConfig<T>;
}) {
  const { tableRef, onResizeStart, columnWidths, minTableWidth, overflowing } =
    useTableColumnResize(table, onColumnSizingChange);
  const sortableSet = new Set<string>(sortable ?? []);
  const isNumeric = (id: string) => numeric.includes(id);
  const rows = table.getRowModel().rows;
  const visibleColumns = table.getVisibleLeafColumns();
  const sortState = sorting ?? [];
  const mobileGroups = mobile.groups ?? groups;
  const rowGroups = groups
    ? groupConsecutiveRows(rows, (row) => groups.key(row.original))
    : [{ key: "", rows }];
  const positionById = new Map(rows.map((row, index) => [row.id, index]));
  const groupHeader = (group: { key: string; rows: Row<T>[] }) =>
    groups ? groups.header(group.rows.map((row) => row.original), group.key) : null;
  return (
    <>
      <div className={cn(styles.scroll, overflowing && styles.scrollX, stickyControls && styles.stickyControls)}>
        <table
          ref={tableRef}
          className={styles.table}
          style={{ minWidth: minTableWidth }}
          aria-label={label}
        >
          <ResizableTableHead
            table={table}
            labels={labels}
            onResizeStart={onResizeStart}
            columnWidths={columnWidths}
            isControlColumn={(id) => controlColumns.includes(id)}
            isRightAligned={isNumeric}
            renderControlHeader={renderControlHeader}
            sortableColumnIds={sortableSet}
            onSort={(id) => onSortingChange?.(cycleHeaderSort(sortState, id))}
            headerAriaSort={(id) => {
              if (!sortableSet.has(id)) return undefined;
              const s = sortState.find((s) => s.id === id);
              return s ? (s.desc ? "descending" : "ascending") : "none";
            }}
            headerIndicator={(id) => {
              const i = sortState.findIndex((s) => s.id === id);
              return i < 0 ? null : (
                <span className="inline-flex items-center gap-0.5">
                  {sortState[i].desc ? (
                    <ArrowDown className="size-3" />
                  ) : (
                    <ArrowUp className="size-3" />
                  )}
                  {sortState.length > 1 && (
                    <span className="text-xs">{i + 1}</span>
                  )}
                </span>
              );
            }}
          />
          <tbody>
            {rowGroups.map((group, groupIndex) => (
              <Fragment key={`group:${groupIndex}:${group.key}`}>
                {groups ? (
                  <tr className={styles.groupRow}>
                    <th colSpan={visibleColumns.length} scope="rowgroup">
                      {groupHeader(group)}
                    </th>
                  </tr>
                ) : null}
                {group.rows.map((row) => (
                  <tr
                    key={row.id}
                    className={cn(
                      // Строка мягко проявляется при первом показе (docs/motion.md, «Строки таблиц»);
                      // при фоновом обновлении строка не пересоздаётся и не мигает.
                      "table-row-fade",
                      onRowClick && "cursor-pointer",
                      rowClassName?.(row),
                    )}
                    style={{ animationDelay: `${Math.min(positionById.get(row.id) ?? 0, 10) * 15}ms` }}
                    data-state={row.getIsSelected() ? "selected" : undefined}
                    data-row-id={row.id}
                    onContextMenu={onRowContextMenu ? (e) => onRowContextMenu(row, e) : undefined}
                    onClick={
                      onRowClick
                        ? (e) => {
                            if (isRowNavigationClick(e))
                              onRowClick(row);
                          }
                        : undefined
                    }
                  >
                    {row.getVisibleCells().map((cell) => (
                      <td
                        key={cell.id}
                        data-control-cell={
                          controlColumns.includes(cell.column.id) || undefined
                        }
                        className={
                          isNumeric(cell.column.id)
                            ? "text-right tabular-nums"
                            : undefined
                        }
                      >
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    ))}
                  </tr>
                ))}
              </Fragment>
            ))}
            {!rows.length && (
              <tr>
                <td
                  colSpan={visibleColumns.length}
                  className="!h-32 text-center text-muted-foreground"
                >
                  {empty}
                </td>
              </tr>
            )}
          </tbody>
          {totals && rows.length > 0 && (
            <tfoot className={styles.totals}>
              <tr>
                {visibleColumns.map((column, index) => (
                  <td
                    key={column.id}
                    className={
                      isNumeric(column.id)
                        ? "text-right tabular-nums"
                        : undefined
                    }
                  >
                    {totals[column.id] ?? (index === 0 ? "Итого" : null)}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      <TableMobileCards
        table={table}
        label={mobile.label ?? label}
        nameColumn={mobile.nameColumn}
        photoColumn={mobile.photoColumn}
        roleColumn={mobile.roleColumn}
        statusColumn={mobile.statusColumn}
        selection={mobile.selection}
        row={mobile.row}
        canOpen={mobile.canOpen}
        actionsPlacement={mobile.actionsPlacement}
        labels={labels}
        onOpen={mobile.onOpen ?? onRowClick}
        empty={empty}
        groups={
          mobileGroups
            ? {
                key: (row) => mobileGroups.key(row.original),
                header: (rows, key) => mobileGroups.header(rows.map((row) => row.original), key),
              }
            : undefined
        }
      />
    </>
  );
}
