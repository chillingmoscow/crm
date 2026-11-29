"use client";

import {
  createContext,
  useCallback,
  useContext,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { PanelRightClose, PanelRightOpen } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { IconTooltip } from "@/components/ui/icon-tooltip";
import { CARD_ASIDE_COOKIE } from "./card-layout-cookie";
import { PageFrame } from "./page-frame";

/**
 * ПРОБА раскладки карточки сущности на широком экране (29.11.2026):
 * слева шапка, вкладки и содержимое, справа закреплённая боковая панель со
 * сводкой, которой нет в формах (итоги месяца, «О сотруднике», последние
 * события). Панель скрывается кнопкой в шапке, тогда содержимое плавно
 * встаёт по центру. Пробные экраны: сотрудник, заведение, смена, права должности.
 * Остальные карточки живут по-старому (`ProfilePageFrame`, колонка 720px)
 * до решения.
 *
 * Метка `data-card-layout` на рамке: по ней общие компоненты (вкладки,
 * журнал, расчёт оплаты) не центрируются в 720px.
 */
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
 * закреплена при прокрутке; уже — под основной колонкой.
 *
 * Скрытие хранится в cookie (`CARD_ASIDE_COOKIE`): сервер сразу рисует
 * страницу и её скелетон в нужном виде (`initialHidden`), поэтому шапка не
 * прыгает после загрузки и аватар перелетает из списка точно на своё место.
 * Панель сворачивается по ширине и гаснет (открытие 400 мс, закрытие 200 мс,
 * `--ease-soft`); основная колонка не шире 1088px и при скрытой панели
 * плавно встаёт по центру.
 */
export function CardBody({
  aside,
  initialHidden = false,
  children,
}: {
  aside?: ReactNode;
  initialHidden?: boolean;
  children: ReactNode;
}) {
  const [hidden, setHidden] = useState(initialHidden);
  const toggle = useCallback(() => {
    setHidden((prev) => {
      document.cookie = `${CARD_ASIDE_COOKIE}=${prev ? "0" : "1"}; path=/; max-age=31536000; samesite=lax`;
      return !prev;
    });
  }, []);
  const open = Boolean(aside) && !hidden;
  return (
    <AsideContext.Provider value={aside ? { hidden, toggle } : null}>
      <div className="flex min-w-0 flex-col gap-6 xl:flex-row xl:items-start xl:gap-0">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-col gap-6 xl:mx-auto xl:max-w-[1088px]">
            {children}
          </div>
        </div>
        {aside ? (
          <div
            data-open={open}
            inert={!open}
            className={cn(
              "min-w-0 data-[open=false]:max-xl:hidden",
              "xl:sticky xl:top-6 xl:w-[372px] xl:shrink-0 xl:overflow-hidden",
              "xl:transition-[width,opacity] xl:duration-[400ms] xl:ease-[var(--ease-soft)]",
              "xl:data-[open=false]:w-0 xl:data-[open=false]:opacity-0 xl:data-[open=false]:duration-200",
            )}
          >
            <aside aria-label="Сводка" className="flex flex-col gap-4 xl:ml-8 xl:w-[340px]">
              {aside}
            </aside>
          </div>
        ) : null}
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
    <IconTooltip label={label}>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={aside.toggle}
        aria-label={label}
        aria-pressed={!aside.hidden}
        className="w-9 px-0 text-muted-foreground hover:text-foreground"
      >
        <Icon />
      </Button>
    </IconTooltip>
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
