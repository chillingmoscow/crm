"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { isRowNavigationClick } from "./row-click";
import styles from "./data-table.module.css";

/**
 * Строка списка на телефоне (`DataTable` → `mobile.row`): две линии вместо карточки
 * «подпись — значение». Слева главное, справа число или статус; остальное — в самой
 * записи, она открывается нажатием. Если открывать нечего, нажатие раскрывает
 * остальные поля под строкой.
 */
export type TableMobileRowContent = {
  /** Первая линия слева: имя, номер, день. Переносится, не обрезается. */
  title: ReactNode;
  /** Значки сразу за названием: «постоянный», «ДР». */
  mark?: ReactNode;
  /** Первая линия справа: сумма или другое главное число. */
  value?: ReactNode;
  /** Вторая линия слева: части через точку. Пустые части пропускаются. */
  meta?: ReactNode[];
  /** Вторая линия справа (под числом): статус. */
  status?: ReactNode;
  /** Заметка на всю ширину под второй линией: рядом со статусом длинный текст сжимался в столбец. */
  note?: ReactNode;
  /** Третья линия: метки, которым не хватает места рядом с названием. */
  badges?: ReactNode;
  /** Слева от текста: фото, значок. */
  media?: ReactNode;
  /** Меню строки вместо столбца `actions`; `null` — без меню. */
  actions?: ReactNode;
  /** Отступ вложенной строки дерева. */
  depth?: number;
  /** Строка-группа дерева: приглушённый фон. */
  group?: boolean;
  /** Группа дерева раскрыта или свёрнута: стрелка слева, нажатие — `onRowClick` таблицы. */
  expanded?: boolean;
};

export function TableMobileRow({
  content,
  select,
  actions,
  selected,
  onOpen,
  details,
}: {
  content: TableMobileRowContent;
  select?: ReactNode;
  actions?: ReactNode;
  selected?: boolean;
  onOpen?: () => void;
  /** Остальные поля: раскрываются, когда у строки нет `onOpen`. */
  details?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const expandable = !onOpen && !!details;
  const activate = onOpen ?? (expandable ? () => setOpen((value) => !value) : undefined);
  const meta = (content.meta ?? []).filter(
    (part) => part !== null && part !== undefined && part !== false && part !== "",
  );
  return (
    <li className={cn(styles.mobileRow, content.group && styles.mobileRowGroup, selected && styles.mobileRowSelected)}>
      <div
        className={cn("flex items-center gap-3", activate && "cursor-pointer")}
        style={content.depth ? { paddingLeft: content.depth * 20 } : undefined}
        onClick={(event) => {
          if (isRowNavigationClick(event)) activate?.();
        }}
      >
        {select ? (
          <label className="touch-target -my-1 -ml-1 flex size-7 shrink-0 cursor-pointer items-center justify-center">
            {select}
          </label>
        ) : null}
        {content.expanded !== undefined ? (
          <ChevronRight
            aria-hidden
            className={cn("size-4 shrink-0 text-muted-foreground transition-transform", content.expanded && "rotate-90")}
          />
        ) : null}
        {content.media}
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <div className={styles.mobileRowTitle}>
              {activate ? (
                <button
                  type="button"
                  className="rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-expanded={content.expanded ?? (expandable ? open : undefined)}
                  aria-controls={expandable && open ? detailsId : undefined}
                  onClick={activate}
                >
                  {content.title}
                </button>
              ) : (
                content.title
              )}
              {content.mark}
            </div>
            {content.value !== undefined && content.value !== null ? (
              <div className={styles.mobileRowValue}>{content.value}</div>
            ) : null}
          </div>
          {meta.length > 0 || content.status ? (
            <div className="mt-0.5 flex items-start justify-between gap-3">
              <div className={styles.mobileRowMeta}>
                <div>
                  {meta.map((part, index) => (
                    <span key={index}>{part}</span>
                  ))}
                </div>
              </div>
              {content.status ? <div className="shrink-0">{content.status}</div> : null}
            </div>
          ) : null}
          {content.note ? (
            <div className="mt-0.5 line-clamp-3 break-words text-[13px] leading-[18px] text-muted-foreground">{content.note}</div>
          ) : null}
          {content.badges ? <div className="mt-1.5 flex flex-wrap gap-1.5 empty:hidden">{content.badges}</div> : null}
        </div>
        {expandable ? (
          <ChevronDown
            aria-hidden
            className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
          />
        ) : null}
        {/* Ячейка действий бывает пустой (нет прав) — тогда места она не занимает. */}
        {actions ? (
          <div data-control-cell className="-mr-2 flex shrink-0 items-center empty:hidden">
            {actions}
          </div>
        ) : null}
      </div>
      {expandable && open ? <div id={detailsId}>{details}</div> : null}
    </li>
  );
}
