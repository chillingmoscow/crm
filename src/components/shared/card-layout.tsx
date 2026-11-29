"use client";

import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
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
 * Раскладка карточки сущности (с 30.11.2026): слева шапка, вкладки и
 * содержимое, справа закреплённая боковая панель «Сводка» с тем, чего нет в
 * формах (сводные цифры, связи, последние события, «О …»). Панель
 * сворачивается «»» в её заголовке в узкую полоску, содержимое плавно встаёт
 * по центру. Обычно подключается через `ProfilePageFrame aside={…}`; общие
 * блоки панели — `card-aside.tsx`. Правило — docs/design-system.md,
 * «Ширина контента → Карточка сущности».
 *
 * Метка `data-card-layout` на рамке: по ней вкладки (`ProfileTabsList`)
 * прижаты влево, а в шторках остаются по центру.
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
    const next = !hidden;
    document.cookie = `${CARD_ASIDE_COOKIE}=${next ? "1" : "0"}; path=/; max-age=31536000; samesite=lax`;
    setHidden(next);
  }, [hidden]);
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
 * и боковая панель «Сводка» (`aside`). Когда карточка шире 1100px (основной
 * колонке остаётся не меньше 720px), панель справа и закреплена при
 * прокрутке; уже — под основной колонкой, без сворачивания. Порог — по
 * ширине карточки (контейнерный запрос, `page-frame.module.css`), а не окна:
 * раскрытое меню слева его сдвигает.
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
  const asideId = useId();
  const collapseRef = useRef<HTMLButtonElement>(null);
  const reopenRef = useRef<HTMLButtonElement>(null);
  // Нажатая кнопка прячется: фокус переводим на ту, что появилась на её
  // месте, а не теряем на body. Только после нажатия, не при загрузке.
  const focusAfter = useRef(false);
  useEffect(() => {
    if (!focusAfter.current) return;
    focusAfter.current = false;
    (hidden ? reopenRef : collapseRef).current?.focus({ preventScroll: true });
  }, [hidden]);
  const toggle = () => {
    focusAfter.current = true;
    if (state) state.toggle();
    else setLocalHidden((prev) => !prev);
  };
  const open = !hidden;
  return (
    <div className={frameStyles.cardContainer}>
      <div className={frameStyles.cardBody}>
        <div className={frameStyles.cardMain}>
          <div className={frameStyles.cardMainInner} data-has-aside={Boolean(aside)}>
            {children}
          </div>
        </div>
        {aside ? (
          <div className={frameStyles.cardAsideWrap} data-open={open}>
            {/* Свёрнутая панель скрыта только когда стоит сбоку
                (`visibility: hidden` — не в фокусе и не для скринридера);
                под содержимым кнопок нет и сводка видна всегда. */}
            <aside id={asideId} aria-label="Сводка" className={frameStyles.cardAside}>
              <div className={frameStyles.cardAsideHead}>
                <span className="text-[13px] font-medium text-muted-foreground">Сводка</span>
                <AsideButton
                  ref={collapseRef}
                  label="Свернуть сводку"
                  expanded={open}
                  controls={asideId}
                  onClick={toggle}
                >
                  <ChevronsRight />
                </AsideButton>
              </div>
              {aside}
            </aside>
            <div className={frameStyles.cardReopen}>
              <AsideButton
                ref={reopenRef}
                label="Показать сводку"
                expanded={open}
                controls={asideId}
                onClick={toggle}
              >
                <ChevronsLeft />
              </AsideButton>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Тихая кнопка сворачивания сводки: 36px, без рамки, серая иконка. */
const AsideButton = forwardRef<
  HTMLButtonElement,
  { label: string; expanded: boolean; controls: string; onClick: () => void; children: ReactNode }
>(function AsideButton({ label, expanded, controls, onClick, children }, ref) {
  return (
    <IconTooltip label={label}>
      <button
        ref={ref}
        type="button"
        onClick={onClick}
        aria-label={label}
        aria-expanded={expanded}
        aria-controls={controls}
        className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-200 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-[18px]"
      >
        {children}
      </button>
    </IconTooltip>
  );
});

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
