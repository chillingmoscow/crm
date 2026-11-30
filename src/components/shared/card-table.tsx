import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Небольшая таблица внутри раздела карточки сущности (экран смены: терминалы,
 * счета, кассовые операции, команда): шапка 12px / 500 на `bg-muted`, строки
 * 14px, числа вправо. Это не страница-список — без сортировки, столбцов и
 * пагинации; для списков — `DataTable`. На телефоне (до 640px) строки
 * становятся карточками «подпись — значение», без горизонтальной прокрутки.
 * Правило — docs/design-system.md, «Таблица внутри карточки».
 */
export type CardTableColumn<T> = {
  key: string;
  label: ReactNode;
  numeric?: boolean;
  /** Ячейка; `rowSpan` — для группы строк (терминал на открытие и закрытие). */
  cell: (row: T, index: number) => ReactNode;
  /** Ячейка занимает несколько строк: возвращает число строк или 0 — пропустить. */
  rowSpan?: (row: T, index: number) => number;
  /** На телефоне значение идёт заголовком карточки, без подписи. */
  title?: boolean;
  className?: string;
};

export function CardTable<T>({
  label,
  columns,
  rows,
  rowKey,
  footer,
}: {
  label: string;
  columns: CardTableColumn<T>[];
  rows: T[];
  rowKey: (row: T, index: number) => string;
  /** Итоговая строка: ячейки по ключам столбцов. */
  footer?: Partial<Record<string, ReactNode>>;
}) {
  const head = "h-11 px-3 text-xs font-medium text-muted-foreground first:pl-5 last:pr-5";
  const cell = "px-3 py-3 align-middle first:pl-5 last:pr-5";
  return (
    <>
      <table aria-label={label} className="hidden w-full border-collapse text-sm sm:table">
        <thead className="bg-muted">
          <tr>
            {columns.map((c) => (
              <th
                key={c.key}
                scope="col"
                className={cn(head, c.numeric ? "text-right" : "text-left", c.className)}
              >
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={rowKey(row, i)} className="border-t">
              {columns.map((c) => {
                const span = c.rowSpan?.(row, i) ?? 1;
                if (span === 0) return null;
                return (
                  <td
                    key={c.key}
                    rowSpan={span > 1 ? span : undefined}
                    className={cn(
                      cell,
                      c.numeric && "text-right tabular-nums",
                      span > 1 && "align-top",
                      c.className,
                    )}
                  >
                    {c.cell(row, i)}
                  </td>
                );
              })}
            </tr>
          ))}
          {footer && (
            <tr className="border-t font-medium">
              {columns.map((c) => (
                <td
                  key={c.key}
                  className={cn(cell, c.numeric && "text-right tabular-nums", c.className)}
                >
                  {footer[c.key]}
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </table>
      <ul aria-label={label} className="divide-y border-t sm:hidden">
        {rows.map((row, i) => (
          <li key={rowKey(row, i)} className="space-y-2 px-5 py-3 text-sm">
            {columns
              .filter((c) => c.title)
              .map((c) => (
                <div key={c.key} className="min-w-0">
                  {c.cell(row, i)}
                </div>
              ))}
            <dl className="space-y-1.5">
              {columns
                .filter((c) => !c.title)
                .map((c) => {
                  const value = c.cell(row, i);
                  if (value === null || value === undefined || value === "") return null;
                  return (
                    <div key={c.key} className="flex items-baseline justify-between gap-3">
                      <dt className="shrink-0 text-muted-foreground">{c.label}</dt>
                      <dd className="min-w-0 text-right tabular-nums">{value}</dd>
                    </div>
                  );
                })}
            </dl>
          </li>
        ))}
        {footer && (
          <li className="space-y-1.5 px-5 py-3 text-sm font-medium">
            {columns.map((c) =>
              footer[c.key] === undefined ? null : (
                <div key={c.key} className="flex items-baseline justify-between gap-3">
                  <span className="text-muted-foreground">{c.title ? "" : c.label}</span>
                  <span className="text-right tabular-nums">{footer[c.key]}</span>
                </div>
              ),
            )}
          </li>
        )}
      </ul>
    </>
  );
}

/** Раздел вкладки: карточка с заголовком 16px, справа — пояснение или действие. */
export function CardSection({
  title,
  meta,
  children,
  flush = false,
}: {
  title: string;
  meta?: ReactNode;
  children: ReactNode;
  /** Таблица до краёв карточки. */
  flush?: boolean;
}) {
  return (
    <section className="min-w-0 overflow-hidden rounded-[14px] border bg-card">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-4">
        <h2 className="text-base font-semibold">{title}</h2>
        {meta && <div className="text-[13px] text-muted-foreground">{meta}</div>}
      </header>
      <div className={flush ? "" : "space-y-3 px-5 pb-5"}>{children}</div>
    </section>
  );
}
