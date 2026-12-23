"use client";

import { useState } from "react";
import type { DateRange } from "react-day-picker";
import { format } from "date-fns";
import { ru } from "date-fns/locale";
import { CalendarDays, ChevronDown, LayoutGrid, Loader2, Plus, ReceiptText, Wand2 } from "lucide-react";
import { PeriodStepper, periodTriggerClass } from "@/components/shared/period-stepper";
import { SegmentSwitch } from "@/components/shared/segment-switch";
import { TableIconButton, TablePageHeader, TablePopoverButton } from "@/components/shared/table";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatShortWeekdayDayMonth, formatWeekdayDayMonth } from "@/lib/format/date";
import { countRu } from "@/lib/format/plural";
import { monthPeriod, normalizePeriod, periodKind, periodTitle, shiftPeriod, weekPeriod, MAX_PERIOD_DAYS } from "@/lib/hall/period";
import { ordersDownText } from "@/lib/hall/open-orders";
import { hallOccupancy, hallScope } from "@/lib/hall/overview";
import { HALL_CARD_VARIANTS, HALL_COLUMN_OPTIONS, toggleHallId, type HallColumns } from "@/lib/hall/view-prefs";
import { addDays } from "@/lib/sales/time";
import { OFFLINE_ACTION_TIP } from "@/lib/workstation/offline";
import { cn } from "@/lib/utils";
import { useHall } from "./hall-context";

/**
 * Шапка «Зала» (DS → «Page header», страница с периодом): заголовок, день со
 * стрелками и «Сегодня»; справа «Залы и раскладка», «Подобрать стол» и «Новый резерв».
 * На телефоне (уже 768px, тот же порог, что у всех действий «Зала» — `useWideScreen`)
 * — только просмотр: без подбора и брони. В «Списке» день можно заменить периодом (неделя,
 * месяц, свой диапазон): стрелки двигают на столько же, а в подписи — период.
 */
export function HallHeader() {
  const hall = useHall();
  const shown = hall.date ?? hall.today;
  const weekday = formatWeekdayDayMonth(shown, new Date(`${hall.today}T12:00:00`)) ?? shown;
  const period = hall.period;
  const list = hall.view === "list";
  const kind = period ? periodKind(period) : "day";
  const label = period ? periodTitle(period, hall.today) : weekday.charAt(0).toUpperCase() + weekday.slice(1);
  // На телефоне день недели короткий («Сб, 19 декабря»): с полным «Сегодня» уезжало
  // одно на следующую строку.
  const shortWeekday = formatShortWeekdayDayMonth(shown, new Date(`${hall.today}T12:00:00`)) ?? shown;
  const phoneLabel = period ? label : shortWeekday.charAt(0).toUpperCase() + shortWeekday.slice(1);
  const step = (dir: 1 | -1) => (period ? hall.setPeriod(shiftPeriod(period, dir)) : hall.setDate(addDays(shown, dir)));
  const [pickerOpen, setPickerOpen] = useState(false);
  const noTables = hall.day.tables.length === 0;
  // Опрос кассы не удаётся дольше 3 минут: тихая пометка — столы «Занят по кассе» на экране
  // по последнему ответу, которому поверили. «Сейчас» — по часам экрана (сервер + прошедшие минуты).
  const now = new Date(Date.parse(hall.day.now) + (hall.nowMin - hall.day.nowMin) * 60_000);
  const ordersDown = hall.isToday && !period ? ordersDownText(hall.day.ordersDownSince, now, hall.day.timezone) : null;

  return (
    <TablePageHeader
      title="Резервы"
      period={
        <>
          <PeriodStepper
            previous={PREV[kind]}
            next={NEXT[kind]}
            onPrevious={() => step(-1)}
            onNext={() => step(1)}
          >
            <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
              <PopoverTrigger asChild>
                <button type="button" className={periodTriggerClass} aria-label={list ? "Выбрать день или период" : "Выбрать день"} aria-busy={hall.loading || undefined}>
                  {/* Пока день грузится — вместо календаря крутится индикатор. */}
                  {hall.loading ? <Loader2 className="size-4 shrink-0 animate-spin" /> : <CalendarDays className="size-4 shrink-0" />}
                  <span className="whitespace-nowrap sm:hidden">{phoneLabel}</span>
                  <span className="hidden whitespace-nowrap sm:inline">{label}</span>
                  <ChevronDown className="size-3 shrink-0" />
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" className={cn("p-0", list ? "w-[min(20rem,calc(100vw-2rem))]" : "w-auto")}>
                {list ? (
                  <PeriodPicker anchor={period?.from ?? shown} onDone={() => setPickerOpen(false)} />
                ) : (
                  <Calendar
                    mode="single"
                    locale={ru}
                    weekStartsOn={1}
                    defaultMonth={new Date(`${shown}T12:00:00`)}
                    selected={new Date(`${shown}T12:00:00`)}
                    captionLayout="dropdown"
                    onSelect={(value) => {
                      if (!value) return;
                      hall.setDate(format(value, "yyyy-MM-dd"));
                      setPickerOpen(false);
                    }}
                  />
                )}
              </PopoverContent>
            </Popover>
          </PeriodStepper>
          {/* На телефоне сегодняшний день уже на экране — кнопка только уносила вид на вторую строку. */}
          <Button
            variant="ghost"
            size="sm"
            className={cn(!period && shown === hall.today && "max-md:hidden")}
            onClick={() => hall.setDate(null)}
          >
            Сегодня
          </Button>
          {ordersDown && (
            <>
              <span className="hidden whitespace-nowrap text-xs text-muted-foreground xl:inline" data-tip="«Занят по кассе» — по последнему ответу кассы">
                {ordersDown}
              </span>
              {/* Уже 1280px шапке тесно: та же пометка значком с подсказкой. */}
              <span
                role="img"
                aria-label={ordersDown}
                data-tip={`${ordersDown.charAt(0).toUpperCase()}${ordersDown.slice(1)} — «Занят по кассе» по последнему ответу`}
                className="inline-flex text-muted-foreground xl:hidden [&_svg]:size-4"
              >
                <ReceiptText />
              </span>
            </>
          )}
        </>
      }
      actions={
        <>
          <ViewMenu />
          <span className="hidden md:inline-flex">
            {/* Без столов подбирать нечего: кнопка неактивна, подсказка говорит почему. */}
            <TableIconButton
              label={noTables ? "Подобрать стол: в заведении пока нет столов" : hall.finderOpen ? "Скрыть подбор стола" : "Подобрать стол"}
              active={hall.finderOpen && !noTables}
              pressed={hall.finderOpen && !noTables}
              disabled={noTables}
              onClick={() => hall.setFinderOpen(!hall.finderOpen)}
            >
              <Wand2 />
            </TableIconButton>
          </span>
          {/* Без столов брони не на что записать — путь к столам показывает пустой экран. */}
          {hall.day.canManage && !noTables && (
            <Button size="sm" className="hidden md:inline-flex" onClick={() => hall.openBooking()}>
              <Plus size={16} />
              Новый резерв
            </Button>
          )}
          {/* Станция без связи: команды закрыты, кнопка видна неактивной и говорит почему. */}
          {hall.manageBlockedOffline && !noTables && (
            <span data-tip={OFFLINE_ACTION_TIP} className="hidden md:inline-flex">
              <Button size="sm" disabled>
                <Plus size={16} />
                Новый резерв
              </Button>
            </span>
          )}
        </>
      }
    />
  );
}

/**
 * «Залы и раскладка»: какие залы показывать (несколько сразу — например, без
 * летней веранды) и, в «Столах», сколько столов в ряд. Выбор запоминается в
 * браузере. У зала — «занято N из M» (сегодня) или число броней (другой день).
 * Кнопка не подсвечивается: выбор залов — постоянная настройка, а не временный фильтр.
 * «Столов в ряд» не предлагает больше, чем помещается на экране (`fitColumns`).
 */
function ViewMenu() {
  const hall = useHall();
  const [open, setOpen] = useState(false);
  const { halls, tables, reservations } = hall.day;
  const pickHalls = halls.length >= 2;
  const pickColumns = hall.view === "cards";
  if (!pickHalls && !pickColumns) return null;
  const hallIds = hall.hallIds;
  const fit = hall.fitColumns;
  const count = (ids: string[] | null) => {
    const scope = hallScope(tables, reservations, ids);
    if (hall.isToday) {
      // Занято — по общей занятости зала (`hall.occupancy`: и гости прошлых дней, чей стол не закрыли).
      const { busy, total } = hallOccupancy(scope.tables, hallScope(tables, hall.occupancy, ids).reservations, hall.cashier);
      return `занято ${busy} из ${total}`;
    }
    // Не сегодня «занято сейчас» не имеет смысла — у зала число броней дня.
    const booked = scope.reservations.filter((r) => r.state !== "cancelled" && r.state !== "no_show").length;
    return countRu(booked, "резерв", "резерва", "резервов");
  };
  const shownNames = hallIds ? halls.filter((h) => hallIds.includes(h.id)).map((h) => h.name).join(", ") : "все";
  const label = pickHalls ? `Залы и раскладка · залы: ${shownNames}` : "Раскладка";

  return (
    <TablePopoverButton
      icon={<LayoutGrid />}
      label={label}
      open={open}
      onOpenChange={setOpen}
      contentClassName="w-80 rounded-[10px] p-1 shadow-md"
      contentLabel={pickHalls ? "Залы и раскладка" : "Раскладка"}
    >
      {pickHalls && (
        <div role="group" aria-label="Залы">
          <p className="px-3 pb-1 pt-2 text-xs font-medium text-muted-foreground">Залы</p>
          <HallRow
            name="Все залы"
            count={count(null)}
            checked={hallIds ? "indeterminate" : true}
            onToggle={() => hall.setHallIds(null)}
          />
          {halls.map((h) => (
            <HallRow
              key={h.id}
              name={h.name}
              count={count([h.id])}
              checked={!hallIds || hallIds.includes(h.id)}
              // Последний выбранный зал не снимается — пустой экран ни к чему.
              locked={hallIds?.length === 1 && hallIds[0] === h.id}
              onToggle={() => hall.setHallIds(toggleHallId(hallIds, h.id, halls))}
            />
          ))}
        </div>
      )}
      {pickColumns && (
        <div className={cn("px-3 pb-3 pt-2", pickHalls && "mt-1 border-t border-border/60")}>
          <p className="pb-2 text-xs font-medium text-muted-foreground">Столов в ряд</p>
          <SegmentSwitch<number>
            ariaLabel="Столов в ряд"
            // Выбрано больше, чем влезает, — на экране меньше: показываем то, что видно.
            value={hall.columns === null ? 0 : fit !== null ? Math.min(hall.columns, fit) : hall.columns}
            options={[
              { value: 0, label: "Авто" },
              ...HALL_COLUMN_OPTIONS.map((n) => ({ value: n, label: String(n), disabled: fit !== null && n > fit })),
            ]}
            onChange={(v) => hall.setColumns(v === 0 ? null : (v as HallColumns))}
            className="flex h-8 w-full"
            buttonClassName="flex-1 px-2 text-[13px] tabular-nums"
          />
          {fit !== null && fit < HALL_COLUMN_OPTIONS[HALL_COLUMN_OPTIONS.length - 1] && (
            <p className="pt-1.5 text-xs text-muted-foreground">На этом экране помещается до {fit} в ряд</p>
          )}
          {/* Вид карточки стола — выбор сотрудника в этом браузере. */}
          <p className="pb-2 pt-3 text-xs font-medium text-muted-foreground">Вид карточки</p>
          <SegmentSwitch
            ariaLabel="Вид карточки"
            value={hall.cardVariant}
            options={HALL_CARD_VARIANTS}
            onChange={hall.setCardVariant}
            className="flex h-8 w-full"
            buttonClassName="flex-1 px-2 text-[13px]"
          />
        </div>
      )}
    </TablePopoverButton>
  );
}

function HallRow({ name, count, checked, locked = false, onToggle }: {
  name: string;
  count: string;
  checked: boolean | "indeterminate";
  locked?: boolean;
  onToggle: () => void;
}) {
  return (
    <label
      className={cn(
        "flex w-full cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-sm hover:bg-accent has-[:focus-visible]:bg-accent",
        locked && "cursor-default",
      )}
      data-tip={locked ? "Хотя бы один зал остаётся на экране" : undefined}
    >
      <Checkbox
        checked={checked}
        disabled={locked}
        onCheckedChange={() => onToggle()}
        className="disabled:cursor-default disabled:opacity-100"
      />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{count}</span>
    </label>
  );
}

const PREV = { day: "Предыдущий день", week: "Предыдущая неделя", month: "Предыдущий месяц", custom: "Предыдущий период" } as const;
const NEXT = { day: "Следующий день", week: "Следующая неделя", month: "Следующий месяц", custom: "Следующий период" } as const;

const PERIOD_KINDS = [
  { value: "day", label: "День" },
  { value: "week", label: "Неделя" },
  { value: "month", label: "Месяц" },
] as const;

const toDate = (iso: string) => new Date(`${iso}T12:00:00`);
const toIso = (d: Date) => format(d, "yyyy-MM-dd");

/**
 * Выбор дня или периода в «Списке»: «День» / «Неделя» / «Месяц» вокруг выбранной даты и свой
 * диапазон на календаре (два нажатия: с какого и по какое число; не больше `MAX_PERIOD_DAYS`
 * дней). «Неделя» и «Месяц» — календарные, пн–вс и с 1-го по последнее число.
 */
function PeriodPicker({ anchor, onDone }: { anchor: string; onDone: () => void }) {
  const hall = useHall();
  const period = hall.period;
  const shown = hall.date ?? hall.today;
  const kind = period ? periodKind(period) : "day";
  const [draft, setDraft] = useState<DateRange | undefined>(
    period ? { from: toDate(period.from), to: toDate(period.to) } : undefined,
  );
  const [error, setError] = useState<string | null>(null);

  const pick = (value: "day" | "week" | "month") => {
    if (value === "day") hall.setDate(anchor);
    else hall.setPeriod(value === "week" ? weekPeriod(anchor) : monthPeriod(anchor));
    onDone();
  };

  return (
    <div className="flex flex-col gap-3 p-3">
      <SegmentSwitch<string>
        ariaLabel="Период"
        value={kind === "custom" ? "" : kind}
        options={PERIOD_KINDS.map((o) => ({ ...o }))}
        onChange={(v) => pick(v as "day" | "week" | "month")}
        className="flex h-8 w-full"
        buttonClassName="flex-1 px-2 text-[13px]"
      />
      <Calendar
        mode="range"
        locale={ru}
        weekStartsOn={1}
        defaultMonth={toDate(period?.from ?? shown)}
        selected={draft}
        captionLayout="dropdown"
        // Сетка на всю ширину окна: колонки равной ширины, ячейки по центру.
        classNames={{ root: "w-full" }}
        className={cn(
          "w-full p-0",
          "[&_[data-range-start=true]]:bg-brand [&_[data-range-start=true]]:text-brand-foreground",
          "[&_[data-range-end=true]]:bg-brand [&_[data-range-end=true]]:text-brand-foreground",
          "[&_[data-range-middle=true]]:bg-brand/15 [&_[data-range-middle=true]]:text-foreground",
          "[&_[data-selected-single=true]]:bg-brand [&_[data-selected-single=true]]:text-brand-foreground",
        )}
        onSelect={(range) => {
          setDraft(range);
          setError(null);
          if (!range?.from || !range.to) return;
          const next = normalizePeriod(toIso(range.from), toIso(range.to));
          if (!next) {
            setError(`Период — не больше ${MAX_PERIOD_DAYS} дней`);
            return;
          }
          hall.setPeriod(next);
          onDone();
        }}
      />
      <p className={cn("text-xs", error ? "text-destructive" : "text-muted-foreground")} role={error ? "alert" : undefined}>
        {error ?? "Для своего периода отметьте первый и последний день"}
      </p>
    </div>
  );
}
