"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { cn } from "@/lib/utils";
import { PageFrame } from "./page-frame";

/**
 * ПРОБА раскладок карточки сущности на широком экране (29.11.2026).
 *
 * Три варианта сравниваются на одних и тех же экранах (сотрудник, заведение,
 * смена, права должности), переключатель внизу экрана — только на локальном
 * стенде. Остальные карточки живут по-старому (`ProfilePageFrame`, колонка
 * 720px) до решения.
 *
 * - `sidebar`  — слева вкладки и содержимое, справа закреплённая сводка;
 * - `rows`     — секции строками: слева название и пояснение, справа поля;
 * - `overview` — первая вкладка «Обзор» со сводкой, формы — строками.
 */
export type CardLayout = "sidebar" | "rows" | "overview";

const LAYOUTS: { value: CardLayout; label: string }[] = [
  { value: "sidebar", label: "Боковая панель" },
  { value: "rows", label: "Строки" },
  { value: "overview", label: "Обзор" },
];
const STORAGE_KEY = "card-layout-trial";
const LayoutContext = createContext<CardLayout | null>(null);

/** Вариант раскладки карточки; `null` — карточка вне пробы. */
export function useCardLayout(): CardLayout | null {
  return useContext(LayoutContext);
}

/**
 * Рамка пробной карточки: `PageFrame` на всю ширину, вариант раскладки в
 * контексте и метка `data-card-layout` — по ней общие компоненты
 * (вкладки, журнал, расчёт оплаты) перестают центрироваться в 720px.
 */
export function CardLayoutFrame({
  className,
  children,
  ...props
}: Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  children: ReactNode | ((layout: CardLayout) => ReactNode);
}) {
  const [layout, setLayout] = useState<CardLayout>("sidebar");
  useEffect(() => {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === "sidebar" || saved === "rows" || saved === "overview") setLayout(saved);
  }, []);
  const pick = useCallback((next: CardLayout) => {
    window.localStorage.setItem(STORAGE_KEY, next);
    setLayout(next);
  }, []);
  return (
    <LayoutContext.Provider value={layout}>
      <PageFrame
        data-card-layout={layout}
        className={cn("flex min-w-0 flex-col gap-6", className)}
        {...props}
      >
        {typeof children === "function" ? children(layout) : children}
      </PageFrame>
      {process.env.NODE_ENV !== "production" && (
        <LayoutSwitcher value={layout} onChange={pick} />
      )}
    </LayoutContext.Provider>
  );
}

function LayoutSwitcher({
  value,
  onChange,
}: {
  value: CardLayout;
  onChange: (value: CardLayout) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Раскладка карточки (проба)"
      className="fixed bottom-5 left-1/2 z-50 flex -translate-x-1/2 items-center gap-1 rounded-full border bg-background/95 p-1 text-[13px] shadow-lg backdrop-blur"
    >
      <span className="px-2 text-muted-foreground">Раскладка</span>
      {LAYOUTS.map((item) => (
        <button
          key={item.value}
          type="button"
          role="radio"
          aria-checked={value === item.value}
          onClick={() => onChange(item.value)}
          className={cn(
            "rounded-full px-3 py-1.5 font-medium transition-colors",
            value === item.value
              ? "bg-foreground text-background"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Тело карточки под шапкой. В варианте `sidebar` — две колонки: основное
 * содержимое и закреплённая справа сводка (`aside`); на узком экране сводка
 * стоит над вкладками, чтобы цифры были видны сразу. В остальных вариантах сводка не показывается: её содержимое живёт в
 * «Обзоре» или во вкладках.
 */
export function CardBody({
  aside,
  children,
}: {
  aside?: ReactNode;
  children: ReactNode;
}) {
  const layout = useCardLayout();
  if (layout !== "sidebar" || !aside) return <>{children}</>;
  return (
    <div className="grid min-w-0 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_340px] xl:gap-8">
      <aside className="flex min-w-0 flex-col gap-4 xl:sticky xl:top-6 xl:order-2">
        {aside}
      </aside>
      <div className="min-w-0 xl:order-1">{children}</div>
    </div>
  );
}

/** Карточка сводки: заголовок 13px серым и содержимое. */
export function SummaryCard({
  title,
  action,
  children,
  className,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("flex flex-col gap-3 rounded-[14px] border bg-card p-5", className)}>
      <header className="flex items-center justify-between gap-3">
        <h2 className="text-[13px] font-medium text-muted-foreground">{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

/** Строка «подпись — значение» в сводке. */
export function SummaryRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 text-sm">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-right font-medium tabular-nums">{children}</dd>
    </div>
  );
}

/** Крупная цифра сводки (смены, часы, начислено). */
export function SummaryStat({
  label,
  value,
  hint,
  onClick,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  onClick?: () => void;
}) {
  const body = (
    <>
      <span className="text-[13px] text-muted-foreground">{label}</span>
      <span className="text-[22px] font-semibold leading-tight tabular-nums">{value}</span>
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
    </>
  );
  return onClick ? (
    <button
      type="button"
      onClick={onClick}
      className="flex min-w-0 flex-col gap-1 rounded-lg text-left transition-colors hover:text-brand"
    >
      {body}
    </button>
  ) : (
    <div className="flex min-w-0 flex-col gap-1">{body}</div>
  );
}

/**
 * Сообщает карточке о смене варианта раскладки (например, чтобы сразу
 * загрузить данные сводки). Вызывается после монтирования и при каждой смене.
 */
export function CardLayoutWatch({ onChange }: { onChange: (layout: CardLayout) => void }) {
  const layout = useCardLayout();
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    if (layout) latest.current(layout);
  }, [layout]);
  return null;
}
