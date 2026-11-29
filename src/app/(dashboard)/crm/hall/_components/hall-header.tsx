"use client";

import { useState } from "react";
import { format } from "date-fns";
import { ru } from "date-fns/locale";
import { CalendarDays, Check, ChevronDown, LayoutGrid, Plus, Wand2 } from "lucide-react";
import { PeriodStepper, periodTriggerClass } from "@/components/shared/period-stepper";
import { TableIconButton, TablePageHeader } from "@/components/shared/table";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatWeekdayDayMonth } from "@/lib/format/date";
import { countRu } from "@/lib/format/plural";
import { hallOccupancy, hallScope } from "@/lib/hall/overview";
import { addDays } from "@/lib/sales/time";
import { cn } from "@/lib/utils";
import { useHall } from "./hall-context";

/**
 * Шапка «Зала» (DS → «Page header», страница с периодом): заголовок, день со
 * стрелками и «Сегодня»; справа «Залы», «Подобрать стол» и «Новая бронь».
 * На телефоне (уже 768px, тот же порог, что у всех действий «Зала» — `useWideScreen`)
 * — только просмотр: без подбора и брони.
 */
export function HallHeader() {
  const hall = useHall();
  const shown = hall.date ?? hall.today;
  const weekday = formatWeekdayDayMonth(shown, new Date(`${hall.today}T12:00:00`)) ?? shown;
  const label = weekday.charAt(0).toUpperCase() + weekday.slice(1);
  const [pickerOpen, setPickerOpen] = useState(false);

  return (
    <TablePageHeader
      title="Зал"
      period={
        <>
          <PeriodStepper
            previous="Предыдущий день"
            next="Следующий день"
            onPrevious={() => hall.setDate(addDays(shown, -1))}
            onNext={() => hall.setDate(addDays(shown, 1))}
          >
            <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
              <PopoverTrigger asChild>
                <button type="button" className={periodTriggerClass} aria-label="Выбрать день">
                  <CalendarDays className="size-4 shrink-0" />
                  <span className="whitespace-nowrap">{label}</span>
                  <ChevronDown className="size-3 shrink-0" />
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-auto p-0">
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
              </PopoverContent>
            </Popover>
          </PeriodStepper>
          <Button variant="ghost" size="sm" onClick={() => hall.setDate(null)}>
            Сегодня
          </Button>
        </>
      }
      actions={
        <>
          <HallsMenu />
          <span className="hidden md:inline-flex">
            <TableIconButton
              label={hall.finderOpen ? "Скрыть подбор стола" : "Подобрать стол"}
              active={hall.finderOpen}
              pressed={hall.finderOpen}
              onClick={() => hall.setFinderOpen(!hall.finderOpen)}
            >
              <Wand2 />
            </TableIconButton>
          </span>
          {hall.day.canManage && (
            <Button size="sm" className="hidden md:inline-flex" onClick={() => hall.openBooking()}>
              <Plus size={16} />
              Новая бронь
            </Button>
          )}
        </>
      }
    />
  );
}

/** «Залы»: все или один зал, у каждого «занято N из M»; при выбранном зале на иконке точка. */
function HallsMenu() {
  const hall = useHall();
  const [open, setOpen] = useState(false);
  const { halls, tables, reservations } = hall.day;
  if (halls.length < 2) return null;
  const current = halls.find((h) => h.id === hall.hallId)?.name ?? "все";
  const options = [{ id: null, name: "Все залы" }, ...halls].map((h) => {
    const scope = hallScope(tables, reservations, h.id);
    if (hall.isToday) {
      // Занято — и гостями прошлых дней, чей стол не закрыли (`carryOver`).
      const { busy, total } = hallOccupancy(scope.tables, hallScope(tables, [...reservations, ...hall.day.carryOver], h.id).reservations);
      return { ...h, count: `занято ${busy} из ${total}` };
    }
    // Не сегодня «занято сейчас» не имеет смысла — у зала число броней дня.
    const booked = scope.reservations.filter((r) => r.state !== "cancelled" && r.state !== "no_show").length;
    return { ...h, count: countRu(booked, "бронь", "брони", "броней") };
  });
  const label = `Залы: ${current}`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip delayDuration={450}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={label}
              className={cn(
                "touch-target relative h-8 w-8 border-border text-muted-foreground hover:border-brand/40 hover:bg-background hover:text-foreground sm:h-9 sm:w-9",
                "[&_svg]:h-3.5 [&_svg]:w-3.5 sm:[&_svg]:h-4 sm:[&_svg]:w-4",
                hall.hallId && "text-foreground",
              )}
            >
              <LayoutGrid />
              <span
                aria-hidden
                className={cn(
                  "absolute right-1 top-1 size-2 rounded-full bg-brand ring-2 ring-background transition-transform duration-300 ease-[var(--ease-soft)]",
                  hall.hallId ? "scale-100" : "scale-0",
                )}
              />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent sideOffset={6}>{label}</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-64 max-w-[calc(100vw-24px)] p-1" aria-label="Залы">
        {options.map((o) => {
          const selected = o.id === hall.hallId;
          return (
            <button
              key={o.id ?? "all"}
              type="button"
              aria-pressed={selected}
              onClick={() => {
                hall.setHallId(o.id);
                setOpen(false);
              }}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent",
                selected && "bg-accent",
              )}
            >
              <span className={cn("min-w-0 truncate", selected && "font-medium")}>{o.name}</span>
              <span className="ml-auto flex shrink-0 items-center gap-2 text-xs tabular-nums text-muted-foreground">
                {o.count}
                <Check className={cn("size-3.5 text-foreground", !selected && "invisible")} />
              </span>
            </button>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}
