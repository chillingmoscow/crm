"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { PanelRightClose, PanelRightOpen } from "lucide-react";
import { cn } from "@/lib/utils";
import { PageFrame } from "./page-frame";

/**
 * ПРОБА раскладки карточки сущности на широком экране (29.11.2026):
 * слева шапка, вкладки и содержимое, справа закреплённая боковая панель со
 * сводкой, которой нет в формах (итоги месяца, «О сотруднике», последние
 * события). Панель скрывается кнопкой в шапке, тогда содержимое встаёт по
 * центру. Пробные экраны: сотрудник, заведение, смена, права должности.
 * Остальные карточки живут по-старому (`ProfilePageFrame`, колонка 720px)
 * до решения.
 *
 * Метка `data-card-layout` на рамке: по ней общие компоненты (вкладки,
 * журнал, расчёт оплаты) не центрируются в 720px.
 */
const STORAGE_KEY = "card-aside-hidden";
const AsideContext = createContext<{ hidden: boolean; toggle: () => void } | null>(null);

/** Рамка пробной карточки: `PageFrame` на всю ширину. */
export function CardLayoutFrame({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <PageFrame
      data-card-layout="sidebar"
      className={cn("flex min-w-0 flex-col gap-6", className)}
      {...props}
    />
  );
}

/**
 * Тело карточки: основная колонка (`children`: шапка, вкладки, содержимое)
 * и боковая панель (`aside`). С компьютера (от 1280px) панель справа и
 * закреплена при прокрутке; на узком экране она идёт после основной колонки.
 * Скрытая панель запоминается в браузере; основная колонка тогда стоит по
 * центру той же ширины, что и рядом с панелью.
 */
export function CardBody({ aside, children }: { aside?: ReactNode; children: ReactNode }) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    setHidden(window.localStorage.getItem(STORAGE_KEY) === "1");
  }, []);
  const toggle = useCallback(() => {
    setHidden((prev) => {
      window.localStorage.setItem(STORAGE_KEY, prev ? "0" : "1");
      return !prev;
    });
  }, []);
  const showAside = Boolean(aside) && !hidden;
  return (
    <AsideContext.Provider value={aside ? { hidden, toggle } : null}>
      <div
        className={cn(
          "grid min-w-0 items-start gap-6",
          showAside && "xl:grid-cols-[minmax(0,1fr)_340px] xl:gap-8",
        )}
      >
        <div
          className={cn(
            "flex min-w-0 flex-col gap-6",
            !showAside && aside && "mx-auto w-full max-w-[1088px]",
          )}
        >
          {children}
        </div>
        {showAside && (
          <aside aria-label="Сводка" className="flex min-w-0 flex-col gap-4 xl:sticky xl:top-6">
            {aside}
          </aside>
        )}
      </div>
    </AsideContext.Provider>
  );
}

/** Кнопка «Скрыть / показать панель» — в `actions` шапки карточки. */
export function CardAsideToggle() {
  const aside = useContext(AsideContext);
  if (!aside) return null;
  const label = aside.hidden ? "Показать панель" : "Скрыть панель";
  const Icon = aside.hidden ? PanelRightOpen : PanelRightClose;
  return (
    <button
      type="button"
      onClick={aside.toggle}
      aria-label={label}
      data-tip={label}
      className="hidden size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground xl:inline-flex"
    >
      <Icon className="size-[18px]" />
    </button>
  );
}

/** Карточка панели: заголовок 13px серым и содержимое. */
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

/** Крупная цифра панели (смены, часы, начислено). */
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

/** Ссылка в шапке карточки панели («Весь журнал»). */
export function SummaryAction({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="text-[13px] font-medium text-brand hover:underline">
      {children}
    </button>
  );
}

/** Строка «подпись — значение» в карточке панели. */
export function SummaryRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 text-[13px]">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-right font-medium tabular-nums">{children}</dd>
    </div>
  );
}
