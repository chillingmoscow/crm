"use client";

import {
  createContext,
  useCallback,
  useContext,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { ChevronsLeft, ChevronsRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { IconTooltip } from "@/components/ui/icon-tooltip";
import { CARD_ASIDE_COOKIE } from "./card-layout-cookie";
import frameStyles from "./page-frame.module.css";

/**
 * ПРОБА раскладки карточки сущности на широком экране (29.11.2026):
 * слева шапка, вкладки и содержимое, справа закреплённая боковая панель со
 * сводкой, которой нет в формах (итоги месяца, «О сотруднике», последние
 * события). Панель сворачивается «»» в её заголовке в узкую полоску,
 * содержимое плавно встаёт по центру. Пробные экраны: сотрудник, заведение, смена, права должности.
 * Остальные карточки живут по-старому (`ProfilePageFrame`, колонка 720px)
 * до решения.
 *
 * Метка `data-card-layout` на рамке: по ней общие компоненты (вкладки,
 * журнал, расчёт оплаты) не центрируются в 720px.
 */
const AsideState = createContext<{ hidden: boolean; toggle: () => void } | null>(null);

/**
 * Свёрнута ли сводка — одно состояние на всё приложение. Раскладка дашборда
 * читает cookie на сервере и отдаёт сюда, поэтому страница и её скелетон
 * сразу рисуются в нужном виде, а переходы между карточками его сохраняют.
 */
export function CardAsideProvider({
  initialHidden,
  children,
}: {
  initialHidden: boolean;
  children: ReactNode;
}) {
  const [hidden, setHidden] = useState(initialHidden);
  const toggle = useCallback(() => {
    setHidden((prev) => {
      document.cookie = `${CARD_ASIDE_COOKIE}=${prev ? "0" : "1"}; path=/; max-age=31536000; samesite=lax`;
      return !prev;
    });
  }, []);
  return <AsideState.Provider value={{ hidden, toggle }}>{children}</AsideState.Provider>;
}

/** Рамка карточки: `PageFrame` на всю ширину. */
export function CardLayoutFrame({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-card-layout="sidebar"
      className={cn(frameStyles.frame, "flex min-w-0 flex-col gap-6", className)}
      {...props}
    />
  );
}

/**
 * Тело карточки: основная колонка (`children`: шапка, вкладки, содержимое)
 * и боковая панель «Сводка» (`aside`). С компьютера (от 1280px) панель справа
 * и закреплена при прокрутке; уже — под основной колонкой, без сворачивания.
 *
 * Сворачивание — на самой панели: «»» в её заголовке. Свёрнутая панель
 * сжимается в узкую полоску у правого края с ««» на том же месте, откуда
 * её разворачивают; содержимое плавно встаёт по центру (ширина 400 мс при
 * открытии, 200 мс при закрытии, `--ease-soft`). Состояние — в cookie
 * (`CARD_ASIDE_COOKIE`): сервер сразу рисует страницу и скелетон в нужном
 * виде, шапка не прыгает и аватар перелетает из списка точно на место.
 * Без `aside` (акт, настройки, интеграции) содержимое на всю ширину рамки:
 * там широкие таблицы и списки.
 */
export function CardBody({ aside, children }: { aside?: ReactNode; children: ReactNode }) {
  const state = useContext(AsideState);
  const [localHidden, setLocalHidden] = useState(false);
  const hidden = state ? state.hidden : localHidden;
  const toggle = state ? state.toggle : () => setLocalHidden((prev) => !prev);
  const open = !hidden;
  return (
    <div className="flex min-w-0 flex-col gap-6 xl:flex-row xl:items-start xl:gap-0">
      <div className="min-w-0 flex-1">
        <div className={cn("flex min-w-0 flex-col gap-6", aside && "xl:mx-auto xl:max-w-[1088px]")}>
          {children}
        </div>
      </div>
      {aside ? (
        <div
          data-open={open}
          className={cn(
            "relative min-w-0",
            "xl:sticky xl:top-6 xl:w-[372px] xl:shrink-0 xl:overflow-hidden",
            "xl:transition-[width] xl:duration-[400ms] xl:ease-[var(--ease-soft)]",
            "xl:data-[open=false]:w-12 xl:data-[open=false]:duration-200",
          )}
        >
          {/* Свёрнутая панель скрыта только с компьютера (`xl:invisible` —
              не в фокусе и не для скринридера); на телефоне кнопок
              сворачивания нет и сводка всегда под содержимым. */}
          <aside
            aria-label="Сводка"
            className={cn(
              "flex flex-col gap-4 xl:ml-8 xl:w-[340px]",
              "xl:transition-[opacity,visibility] xl:duration-300 xl:ease-[var(--ease-soft)]",
              hidden && "xl:invisible xl:opacity-0 xl:duration-150",
            )}
          >
            <div className="hidden h-9 items-center justify-between xl:flex">
              <span className="text-[13px] font-medium text-muted-foreground">Сводка</span>
              <AsideButton label="Свернуть сводку" onClick={toggle}>
                <ChevronsRight />
              </AsideButton>
            </div>
            {aside}
          </aside>
          <div
            className={cn(
              "absolute right-0 top-0 hidden xl:block",
              "transition-[opacity,visibility] duration-300 ease-[var(--ease-soft)]",
              open ? "invisible opacity-0 duration-150" : "visible opacity-100 delay-100",
            )}
          >
            <AsideButton label="Показать сводку" onClick={toggle}>
              <ChevronsLeft />
            </AsideButton>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Тихая кнопка сворачивания сводки: 36px, без рамки, серая иконка. */
function AsideButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <IconTooltip label={label}>
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-200 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-[18px]"
      >
        {children}
      </button>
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
