import type { ReactNode } from "react";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";

type TableBulkBarProps = {
  selectedCount: number;
  onClear: () => void;
  actions?: ReactNode;
  /** Доп. сводка рядом со счётчиком (например, сумма по выделенным строкам). */
  summary?: ReactNode;
  colSpan?: number;
  floating?: boolean;
};

export function TableBulkBar({ selectedCount, onClear, actions, summary, colSpan, floating }: TableBulkBarProps) {
  if (selectedCount <= 0) return null;

  const content = (
    <>
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={onClear}
          aria-label="Снять выбор"
          data-tip="Снять выбор"
          className="touch-target inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
        <span className="whitespace-nowrap text-sm font-medium text-brand">Выбрано {selectedCount}</span>
        {summary}
      </div>
      {actions ? (
        // Мобильный: кнопки переносятся (flex-wrap), занимают всю ширину под
        // счётчиком. Десктоп: прижаты вправо, в одну строку со скроллом.
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:ml-auto sm:flex-nowrap sm:overflow-x-auto">
          {actions}
        </div>
      ) : null}
    </>
  );

  if (colSpan) {
    return (
      <tr className="h-11 border-b bg-brand/10">
        <th colSpan={colSpan} className="px-3 py-2 text-left">
          <div className="flex items-center gap-3">{content}</div>
        </th>
      </tr>
    );
  }

  return (
    <div
      className={cn(
        // Мобильный: вертикальная раскладка (счётчик сверху, кнопки снизу) —
        // иначе «Выбрано N» зажимается под кнопки. Десктоп: одна строка.
        "relative flex min-h-11 flex-col items-stretch gap-2 border bg-brand/10 px-4 py-2 sm:flex-row sm:items-center sm:gap-3",
        floating
          // Ширина фиксированная (w-[calc(100%-2rem)] до max-w-3xl, центр через
          // translate): бар не «прыгает» в размере, когда кнопки действий
          // появляются/исчезают в зависимости от выборки.
          ? "fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] left-1/2 z-50 w-[calc(100%-2rem)] max-w-3xl -translate-x-1/2 rounded-lg border-border bg-background/95 shadow-md backdrop-blur"
          : "border-x-0 border-t-0",
      )}
    >
      {content}
    </div>
  );
}
