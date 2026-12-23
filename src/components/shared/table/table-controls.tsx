"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowUpDown,
  Download,
  Filter,
  MoreHorizontal,
  Search,
  Settings2,
  Upload,
  X,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

/**
 * Внутри меню «⋯» (телефон) кнопки инструментов рисуются строками с подписью.
 * `close` закрывает меню после действия.
 */
const MenuRowContext = createContext<{ close: () => void } | null>(null);

const menuRowClass =
  "h-11 w-full justify-start gap-3 px-3 text-sm font-normal [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground";

type TableControlSearch = {
  value: string;
  onChange: (value: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  placeholder?: string;
};

type TableControlPopover = {
  active?: boolean;
  content?: ReactNode;
  label?: string;
  align?: "start" | "center" | "end";
  onClick?: () => void;
};

type TableControlAction = {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  loading?: boolean;
};

type TableControlsProps = {
  search?: TableControlSearch;
  filters?: TableControlPopover;
  sort?: TableControlPopover;
  columns?: TableControlPopover;
  importAction?: TableControlAction;
  exportAction?: TableControlAction;
  primaryActions?: ReactNode;
  secondaryActions?: ReactNode;
  summary?: ReactNode;
  className?: string;
  /**
   * На телефоне сортировка, импорт, экспорт и второстепенные кнопки уходят в
   * «⋯», настройка столбцов скрыта (в карточках она не нужна). `false` — для
   * таблиц, которые и на телефоне остаются таблицами.
   */
  collapseOnPhone?: boolean;
};

export function TableControls({
  search,
  filters,
  sort,
  columns,
  importAction,
  exportAction,
  primaryActions,
  secondaryActions,
  summary,
  className,
  collapseOnPhone = true,
}: TableControlsProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (search?.open) inputRef.current?.focus();
  }, [search?.open]);

  const [moreOpen, setMoreOpen] = useState(false);
  const extras = [sort, importAction, exportAction, secondaryActions].filter(
    Boolean,
  ).length;
  // Ради одной кнопки меню не заводим.
  const collapse = collapseOnPhone && extras > 1;

  const sortControl = sort ? (
    sort.onClick ? (
      <TooltipIconButton
        label={sort.label ?? "Сортировка"}
        active={sort.active}
        onClick={sort.onClick}
      >
        <ArrowUpDown className="h-4 w-4" />
      </TooltipIconButton>
    ) : sort.content ? (
      <TableControlPopoverButton
        icon={<ArrowUpDown className="h-4 w-4" />}
        active={sort.active}
        label={sort.label ?? "Сортировка"}
        align={sort.align}
      >
        {sort.content}
      </TableControlPopoverButton>
    ) : null
  ) : null;

  const columnsControl = columns ? (
    <TableControlPopoverButton
      icon={<Settings2 className="h-4 w-4" />}
      active={columns.active}
      label={columns.label ?? "Столбцы"}
      align={columns.align}
    >
      {columns.content}
    </TableControlPopoverButton>
  ) : null;

  const transferControls = (
    <>
      {importAction ? (
        <TooltipIconButton
          label={importAction.label}
          disabled={importAction.disabled || importAction.loading}
          onClick={importAction.onClick}
        >
          <Upload className="h-4 w-4" />
        </TooltipIconButton>
      ) : null}
      {exportAction ? (
        <TooltipIconButton
          label={exportAction.label}
          disabled={exportAction.disabled || exportAction.loading}
          onClick={exportAction.onClick}
        >
          <Download className="h-4 w-4" />
        </TooltipIconButton>
      ) : null}
      {secondaryActions}
    </>
  );

  return (
    // По умолчанию тулбар — content-width и прижат вправо родителем
    // (justify-between/justify-end), чтобы кнопки стояли справа и делили
    // строку с левым контентом (напр. «Черновик …» в форме). Только когда
    // открыт поиск, на мобильном тулбар становится w-full, чтобы поле
    // поиска уместилось отдельной строкой ниже; иконки при этом держим
    // справа через justify-end. На sm+ — всегда content-width.
    <div data-table-controls className={cn("flex items-center gap-2", search?.open && "w-full sm:w-auto", className)}>
      <div
        className={cn(
          // gap-1.5 на мобильном — чтобы ряд кнопок (вкл. «Обновить итоги»)
          // влезал в одну строку на узких экранах; на sm+ — обычный gap-2.
          "flex flex-wrap items-center justify-end gap-1.5 sm:gap-2",
          search?.open && "w-full sm:w-auto",
        )}
      >
        {search ? (
          <TooltipIconButton
            label={search.open ? "Скрыть поиск" : "Показать поиск"}
            active={search.open}
            onClick={() => {
              if (search.open) search.onChange("");
              search.onOpenChange(!search.open);
            }}
          >
            <Search className="h-4 w-4" />
          </TooltipIconButton>
        ) : null}

        {/* Поле поиска. На мобильном (order-last + w-full) переносится на
            отдельную строку под кнопками — на узких экранах рядом с
            иконками для него нет места. На sm+ (order-first + фикс-ширина)
            стоит слева, как раньше. */}
        {/* На sm+ поле всегда в разметке и плавно раздвигается (docs/motion.md),
            сдвигая кнопки влево; на телефоне — отдельной строкой, как раньше. */}
        {search ? (
          <div
            data-table-search={search.open ? "open" : "closed"}
            className={cn(
              "relative order-last sm:order-first",
              "transition-[width,opacity] duration-500 ease-[cubic-bezier(0.32,0.72,0,1)]",
              search.open ? "w-full opacity-100 sm:w-72" : "hidden sm:block sm:w-0 sm:opacity-0 sm:pointer-events-none",
            )}
            aria-hidden={!search.open || undefined}
          >
            <Input
              ref={inputRef}
              value={search.value}
              onChange={(event) => search.onChange(event.target.value)}
              placeholder={search.placeholder ?? "Поиск"}
              tabIndex={search.open ? undefined : -1}
              // text-base (16px) на мобильном — iOS Safari НЕ зумит экран при
              // фокусе на input с font-size ≥ 16px. На sm+ — обычный text-sm.
              className="h-9 w-full pr-8 text-base sm:text-sm"
            />
            {search.value ? (
              <button
                type="button"
                className="touch-target absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                onClick={() => search.onChange("")}
                aria-label="Очистить поиск"
              >
                <X className="h-4 w-4" />
              </button>
            ) : null}
          </div>
        ) : null}

        {filters ? (
          filters.onClick ? (
            <TooltipIconButton
              label={filters.label ?? "Фильтры"}
              active={filters.active}
              onClick={filters.onClick}
            >
              <Filter className="h-4 w-4" />
            </TooltipIconButton>
          ) : filters.content ? (
            <TableControlPopoverButton
              icon={<Filter className="h-4 w-4" />}
              active={filters.active}
              label={filters.label ?? "Фильтры"}
              align={filters.align}
            >
              {filters.content}
            </TableControlPopoverButton>
          ) : null
        ) : null}

        {collapse ? (
          <>
            <div className="hidden sm:contents">
              {sortControl}
              {columnsControl}
              {transferControls}
            </div>
            <div className="sm:hidden">
              <Popover open={moreOpen} onOpenChange={setMoreOpen}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label="Ещё"
                    className="touch-target h-8 w-8 border-border text-muted-foreground"
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  data-tools-menu
                  align="end"
                  collisionPadding={12}
                  className="flex w-64 flex-col gap-0.5 rounded-xl p-1.5 shadow-lg"
                >
                  <MenuRowContext.Provider value={{ close: () => setMoreOpen(false) }}>
                    {sortControl}
                    {transferControls}
                  </MenuRowContext.Provider>
                </PopoverContent>
              </Popover>
            </div>
          </>
        ) : (
          <>
            {sortControl}
            {collapseOnPhone ? (
              <div className="hidden sm:contents">{columnsControl}</div>
            ) : (
              columnsControl
            )}
            {transferControls}
          </>
        )}

        {primaryActions ? <div data-table-primary>{primaryActions}</div> : null}
      </div>
      {summary ? <span className="sr-only">{summary}</span> : null}
    </div>
  );
}

export function TooltipIconButton({
  label,
  active,
  pressed,
  disabled,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  /** Кнопка-переключатель режима страницы (архив): `aria-pressed`. */
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const menu = useContext(MenuRowContext);
  if (menu)
    return (
      <Button
        type="button"
        variant="ghost"
        className={cn(menuRowClass, active && "bg-accent")}
        disabled={disabled}
        aria-pressed={pressed}
        onClick={() => {
          menu.close();
          onClick();
        }}
      >
        {children}
        <span className="min-w-0 truncate">{label}</span>
      </Button>
    );
  return (
    <Tooltip delayDuration={450}>
      <TooltipTrigger asChild>
        <span className="inline-flex">
          <Button
            type="button"
            variant="outline"
            size="icon"
            className={cn(
              // На мобильном кнопки/иконки мельче (h-8 + svg 3.5), на sm+ —
              // обычный размер (h-9 + svg 4). Узкие экраны: ряд контролов
              // (вкл. «Обновить итоги») влезает в одну строку.
              "touch-target h-8 w-8 border-border text-muted-foreground hover:border-brand/40 hover:bg-background hover:text-foreground sm:h-9 sm:w-9",
              "[&_svg]:h-3.5 [&_svg]:w-3.5 sm:[&_svg]:h-4 sm:[&_svg]:w-4",
              active ? "border-brand bg-background text-foreground shadow-[0_0_0_2px_hsl(var(--brand)/0.16)] hover:border-brand hover:bg-background" : null,
            )}
            disabled={disabled}
            onClick={onClick}
            aria-label={label}
            aria-pressed={pressed}
          >
            {children}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Иконка-кнопка инструментов с поповером (фильтр, колонки, «Залы» в «Зале»).
 * `open`/`onOpenChange` — когда поповер закрывает выбор внутри него;
 * `contentClassName` — свои размеры и отступы содержимого (список вариантов).
 */
export function TableControlPopoverButton({
  icon,
  active,
  label,
  align = "end",
  open,
  onOpenChange,
  contentClassName,
  contentLabel,
  children,
}: {
  icon: ReactNode;
  active?: boolean;
  label: string;
  align?: "start" | "center" | "end";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  contentClassName?: string;
  contentLabel?: string;
  children: ReactNode;
}) {
  const menu = useContext(MenuRowContext);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {menu ? (
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" className={cn(menuRowClass, active && "bg-accent")}>
            {icon}
            <span className="min-w-0 truncate">{label}</span>
          </Button>
        </PopoverTrigger>
      ) : (
        <Tooltip delayDuration={450}>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className={cn(
                  "touch-target h-8 w-8 sm:h-9 sm:w-9 border-border text-muted-foreground hover:border-brand/40 hover:bg-background hover:text-foreground",
                  "[&_svg]:h-4 [&_svg]:w-4",
                  active ? "border-brand bg-background text-foreground shadow-[0_0_0_2px_hsl(var(--brand)/0.16)] hover:border-brand hover:bg-background" : null,
                )}
                aria-label={label}
              >
                {icon}
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent sideOffset={6}>
            {label}
          </TooltipContent>
        </Tooltip>
      )}
      <PopoverContent align={align} collisionPadding={12} tabIndex={-1} aria-label={contentLabel} onOpenAutoFocus={(event) => {event.preventDefault();if (event.target instanceof HTMLElement) event.target.focus({preventScroll:true});}} className={cn("max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[calc(100vw-24px)] overflow-y-auto overscroll-contain rounded-xl p-3 shadow-lg", contentClassName)}>
        <MenuRowContext.Provider value={null}>{children}</MenuRowContext.Provider>
      </PopoverContent>
    </Popover>
  );
}
