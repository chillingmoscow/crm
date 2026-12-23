"use client";

import { Fragment, type ReactNode } from "react";
import { flexRender, type Table, type Row } from "@tanstack/react-table";
import { cn } from "@/lib/utils";
import { groupConsecutiveRows } from "./group-rows";
import { isRowNavigationClick } from "./row-click";
import { TableMobileRow, type TableMobileRowContent } from "./table-mobile-row";
import styles from "./data-table.module.css";

/** Mobile presentation of the same rows, selection, fields and ordering as the desktop table. */
export function TableMobileCards<T>({
  table,
  label,
  nameColumn,
  photoColumn,
  roleColumn,
  statusColumn,
  labels,
  selection,
  empty,
  onOpen,
  actionsPlacement = "header",
  groups,
  row: compactRow,
  canOpen,
}: {
  table: Table<T>;
  label: string;
  nameColumn: string;
  photoColumn?: string;
  roleColumn?: string;
  statusColumn?: string;
  labels: Record<string, string>;
  selection?: ReactNode;
  empty: ReactNode;
  onOpen?: (row: Row<T>) => void;
  actionsPlacement?: "header" | "footer";
  /** Заголовки групп над карточками — те же, что строки-подзаголовки таблицы. */
  groups?: { key: (row: Row<T>) => string; header: (rows: Row<T>[], key: string) => ReactNode };
  /** Строка в две линии вместо карточки (см. `TableMobileRowContent`). */
  row?: (row: T) => TableMobileRowContent;
  /** Открывается ли строка; закрытая раскрывает остальные поля на месте. */
  canOpen?: (row: T) => boolean;
}) {
  const rows = table.getRowModel().rows;
  const rowGroups = groups ? groupConsecutiveRows(rows, groups.key) : [{ key: "", rows }];
  return (
    <section className={styles.mobileCards} aria-label={label}>
      {selection}
      {rowGroups.map((group, groupIndex) => (
        <Fragment key={`group:${groupIndex}:${group.key}`}>
          {groups ? <div className={styles.mobileGroupHeader}>{groups.header(group.rows, group.key)}</div> : null}
          {compactRow ? (
            <ul className={styles.mobileRows}>
              {group.rows.map((row) => {
                const cells = row.getVisibleCells();
                const control = (id: string) => {
                  const cell = cells.find((c) => c.column.id === id);
                  return cell ? flexRender(cell.column.columnDef.cell, cell.getContext()) : null;
                };
                const fields = cells.filter((cell) => !["select", "actions", nameColumn].includes(cell.column.id));
                const content = compactRow(row.original);
                const opens = !!onOpen && (canOpen?.(row.original) ?? true);
                return (
                  <TableMobileRow
                    key={row.id}
                    content={content}
                    select={control("select")}
                    actions={content.actions !== undefined ? content.actions : control("actions")}
                    selected={row.getIsSelected()}
                    onOpen={opens ? () => onOpen(row) : undefined}
                    details={
                      opens || fields.length === 0 ? undefined : (
                        <dl className={styles.cardFields}>
                          {fields.map((cell) => (
                            <div key={cell.id}>
                              <dt>{labels[cell.column.id]}</dt>
                              <dd>{flexRender(cell.column.columnDef.cell, cell.getContext())}</dd>
                            </div>
                          ))}
                        </dl>
                      )
                    }
                  />
                );
              })}
            </ul>
          ) : group.rows.map((row) => {
            const cells = row.getVisibleCells();
            const render = (id: string | undefined) => {
              if (!id) return null;
              const cell = cells.find((c) => c.column.id === id);
              return cell
                ? flexRender(cell.column.columnDef.cell, cell.getContext())
                : null;
            };
            const details = cells.filter(
              (cell) =>
                ![
                  nameColumn,
                  photoColumn,
                  roleColumn,
                  statusColumn,
                  "select",
                  "actions",
                ].includes(cell.column.id),
            );
            const hasRole = !!roleColumn && cells.some((c) => c.column.id === roleColumn);
            const hasStatus = cells.some((c) => c.column.id === statusColumn);
            return (
              <article
                key={row.id}
                className={cn(
                  styles.mobileCard,
                  row.getIsSelected() && styles.mobileCardSelected,
                  // Карточка открывает запись: курсор-указатель нужен iOS, чтобы
                  // тап давал click, и подсказкам по касанию (GlobalTooltip) — тап
                  // по имени в карточке открывает запись, а не подсказку.
                  onOpen && "cursor-pointer",
                )}
                onClick={(event) => {
                  if (isRowNavigationClick(event)) onOpen?.(row);
                }}
              >
                <div className="flex items-start gap-3">
                  {render(photoColumn)}
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className={styles.cardName}>{render(nameColumn)}</div>
                    {hasRole && (
                      <div className="text-sm text-muted-foreground">
                        {render(roleColumn)}
                      </div>
                    )}
                  </div>
                  {cells.some((cell) => cell.column.id === "select") ? (
                    <label className="touch-target flex size-9 shrink-0 cursor-pointer items-center justify-center -mr-2">
                      {render("select")}
                    </label>
                  ) : actionsPlacement === "header" ? (
                    <div data-control-cell className="flex h-9 shrink-0 items-center">
                      {render("actions")}
                    </div>
                  ) : null}
                </div>
                {hasStatus && <div className={cn("mt-3", styles.cardStatus)}>{render(statusColumn!)}</div>}
                {details.length > 0 && (
                  <dl className={styles.cardFields}>
                    {details.map((cell) => (
                      <div key={cell.id}>
                        <dt>{labels[cell.column.id]}</dt>
                        <dd>
                          {flexRender(
                            cell.column.columnDef.cell,
                            cell.getContext(),
                          )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
                {actionsPlacement === "footer" &&
                  cells.some((cell) => cell.column.id === "actions") && (
                    <div data-control-cell className="mt-4 flex justify-end">
                      {render("actions")}
                    </div>
                  )}
              </article>
            );
          })}
        </Fragment>
      ))}
      {!rows.length && (
        <div className="rounded-lg border px-5 py-10 text-center text-sm text-muted-foreground">
          {empty}
        </div>
      )}
    </section>
  );
}
