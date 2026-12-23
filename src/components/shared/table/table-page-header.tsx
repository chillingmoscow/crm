import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

type TablePageHeaderProps = {
  title: ReactNode;
  /** Число записей раздела; при активных условиях — строка «N из M». */
  count?: number | string;
  /**
   * Описание под заголовком. У списков по эталону его нет (что это за
   * страница, объясняет справка «?»); оставлено для страниц, которые ещё не
   * приведены к эталону.
   */
  subtitle?: ReactNode;
  meta?: ReactNode;
  /**
   * Период или вид страницы: `PeriodStepper`, «Сегодня». Если задан, заголовок
   * стоит один на строке, а инструменты переезжают в строку периода.
   */
  period?: ReactNode;
  /** Инструменты и главная кнопка: всегда в нижней строке шапки, справа. */
  actions?: ReactNode;
  className?: string;
};

/**
 * Шапка страницы-списка. Правило из `docs/design-system.md` → «Шапка страницы-списка»:
 * инструменты стоят в нижней строке шапки — в строке периода, если он есть,
 * и напротив заголовка, если его нет.
 */
export function TablePageHeader({
  title,
  count,
  subtitle,
  meta,
  period,
  actions,
  className,
}: TablePageHeaderProps) {
  // Очень длинное слово («инвентаризации») при 28px не оставляет на телефоне
  // места кнопке и уносит счётчик на третью строку.
  const longTitle =
    typeof title === "string" && title.split(" ").some((word) => word.length >= 13);
  const heading = (
    <div data-head-title className="min-w-0">
      {/* Длинный заголовок переносится, а не обрезается многоточием
          («Акты инвентаризац…» на телефоне). */}
      <h1
        className={cn(
          "break-words font-bold leading-[1.2] tracking-[-0.5px] [text-wrap:balance] sm:text-[36px]",
          longTitle ? "text-[24px]" : "text-[28px]",
        )}
      >
        {count === undefined ? (
          title
        ) : (
          // Длинный заголовок переносится, счётчик идёт в строку сразу за
          // последним словом (во флексе перенесённый заголовок занимал всю
          // ширину, и счётчик уезжал к правому краю).
          <>
            {title}
            <span
              className="ml-3 inline-flex h-7 min-w-7 items-center justify-center rounded-md bg-muted px-2 align-middle text-sm font-normal leading-none tracking-normal tabular-nums text-muted-foreground"
              aria-label={`Всего: ${count}`}
            >
              {count}
            </span>
          </>
        )}
      </h1>
      {subtitle ? (
        <div className="mt-1 text-sm text-muted-foreground">{subtitle}</div>
      ) : null}
      {meta ? <div className="mt-2 flex flex-wrap gap-2">{meta}</div> : null}
    </div>
  );
  const tools = actions ? (
    <div data-head-tools className="flex min-w-0 max-w-full shrink-0 flex-wrap items-center gap-2">
      {actions}
    </div>
  ) : null;

  if (period)
    return (
      <div data-page-head className={cn("flex flex-col gap-5", className)}>
        {heading}
        <div data-head-row className="flex min-h-9 flex-wrap items-center justify-between gap-3">
          <div data-head-period className="flex min-w-0 flex-wrap items-center gap-2">
            {period}
          </div>
          {tools}
        </div>
      </div>
    );

  return (
    <div
      data-page-head
      className={cn(
        "flex flex-col gap-4 md:flex-row md:flex-wrap md:justify-between",
        // С описанием инструменты прижаты к низу, в линию с ним; без описания
        // стоят по центру высоты заголовка.
        subtitle ? "md:items-end" : "md:items-center",
        className,
      )}
    >
      {heading}
      {tools}
    </div>
  );
}
