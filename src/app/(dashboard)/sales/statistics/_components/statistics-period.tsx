"use client";
import { useMemo, useState } from "react";
import { CalendarRange, Check, ChevronDown, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogHotkeyHint,
  DialogIcon,
  DialogTitle,
} from "@/components/ui/dialog";
import { hotkeyEventFrom, hotkeyFromPopup, isConfirmHotkey } from "@/components/ui/dialog-tone";
import { Label } from "@/components/ui/label";
import { OptionSelect } from "@/components/ui/option-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TableControlPin } from "@/components/shared/table";
import { cn } from "@/lib/utils";
import { monthLabel } from "@/lib/sales/format";
import { countRu } from "@/lib/format/plural";
import {
  MAX_REFRESH_MONTHS,
  periodLabel,
  periodRange,
  presetLabels,
  refreshMonths,
  reportsWaitHours,
  type PeriodPreset,
  type StatisticsPeriod,
} from "@/lib/sales/statistics-period";

const presetOrder = ["all", "year", "prev-year", "last-12"] as const;
const capital = (text: string) => text.replace(/^./, (c) => c.toUpperCase());

/** Пресеты и «Свой период» — общие для кнопки периода и окна обновления отчётов. */
function PeriodFields({
  value,
  onChange,
  months,
  currentMonth,
  onPicked,
}: {
  value: StatisticsPeriod;
  onChange: (next: StatisticsPeriod) => void;
  /** Месяцы для списков «С» и «По», новые сверху. */
  months: string[];
  currentMonth: string;
  /** Выбран готовый пресет (для закрытия выпадающего окна). */
  onPicked?: () => void;
}) {
  const options = useMemo(
    () => months.map((m) => ({ value: m, label: capital(monthLabel(m)) })),
    [months],
  );
  const pick = (preset: PeriodPreset) => {
    if (preset !== "custom") {
      onChange({ preset, from: "", to: "" });
      onPicked?.();
      return;
    }
    // Своё начинается с выбранного сейчас диапазона, а не с пустых полей.
    const range = periodRange(value, currentMonth);
    onChange({
      preset,
      from: range.from ?? months.at(-1) ?? currentMonth,
      to: range.to ?? months[0] ?? currentMonth,
    });
  };
  const item = (preset: PeriodPreset, label: string) => (
    <button
      key={preset}
      type="button"
      aria-pressed={value.preset === preset}
      onClick={() => pick(preset)}
      className={cn(
        "flex w-full items-center justify-between gap-2 rounded-sm px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent",
        value.preset === preset && "bg-accent",
      )}
    >
      {label}
      {value.preset === preset && <Check className="size-3.5 shrink-0" />}
    </button>
  );
  return (
    <div className="space-y-1">
      {presetOrder.map((p) => item(p, presetLabels[p]))}
      {item("custom", "Свой период")}
      {value.preset === "custom" && (
        <div className="grid grid-cols-2 gap-2 px-1 pb-1 pt-2">
          <div className="min-w-0 space-y-1">
            <Label className="text-xs text-muted-foreground">С</Label>
            <OptionSelect
              aria-label="Начало периода"
              value={value.from}
              onValueChange={(from) => onChange({ ...value, from })}
              options={options}
              className="h-9"
            />
          </div>
          <div className="min-w-0 space-y-1">
            <Label className="text-xs text-muted-foreground">По</Label>
            <OptionSelect
              aria-label="Конец периода"
              value={value.to}
              onValueChange={(to) => onChange({ ...value, to })}
              options={options}
              className="h-9"
            />
          </div>
        </div>
      )}
    </div>
  );
}

/** Кнопка периода в шапке: подпись — выбранный период, окно — пресеты и свой диапазон. */
export function StatisticsPeriodButton({
  value,
  onChange,
  months,
  currentMonth,
}: {
  value: StatisticsPeriod;
  onChange: (next: StatisticsPeriod) => void;
  months: string[];
  currentMonth: string;
}) {
  const [open, setOpen] = useState(false);
  const active = value.preset !== "all";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          aria-label="Период статистики"
          className={cn(active && "border-brand/30 bg-brand/10 text-brand hover:bg-brand/15 hover:text-brand")}
        >
          <CalendarRange className="size-4" />
          <span className="max-w-[220px] truncate">
            {periodLabel(value, currentMonth, (m) => monthLabel(m))}
          </span>
          <ChevronDown className="size-3.5 opacity-70" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 max-w-[calc(100vw-24px)] p-1">
        <PeriodFields
          value={value}
          onChange={onChange}
          months={months}
          currentMonth={currentMonth}
          onPicked={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
}

/** Чип выбранного периода в строке условий: подпись, окно выбора и крестик сброса. */
export function StatisticsPeriodPin({
  value,
  onChange,
  onClear,
  months,
  currentMonth,
}: {
  value: StatisticsPeriod;
  onChange: (next: StatisticsPeriod) => void;
  onClear: () => void;
  months: string[];
  currentMonth: string;
}) {
  if (value.preset === "all") return null;
  return (
    <TableControlPin
      active
      icon={<CalendarRange />}
      label={periodLabel(value, currentMonth, (m) => monthLabel(m))}
      clearLabel="Сбросить период"
      onClear={onClear}
    >
      <PeriodFields value={value} onChange={onChange} months={months} currentMonth={currentMonth} />
    </TableControlPin>
  );
}

/** «Обновить отчёты»: выбрать период и запросить отчёты Quick Resto за все его месяцы. */
export function RefreshReportsDialog({
  open,
  onOpenChange,
  initial,
  months,
  currentMonth,
  earliest,
  busy,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Период страницы: окно открывается на нём; «Всё время» заменяется текущим годом. */
  initial: StatisticsPeriod;
  months: string[];
  currentMonth: string;
  earliest: string | null;
  busy: boolean;
  onConfirm: (from: string, to: string) => void;
}) {
  const [draft, setDraft] = useState<StatisticsPeriod>(initial);
  const [seen, setSeen] = useState(false);
  // Каждое открытие начинается с периода страницы (без запоминания прошлого выбора окна).
  if (open !== seen) {
    setSeen(open);
    if (open) setDraft(initial.preset === "all" ? { preset: "year", from: "", to: "" } : initial);
  }
  const list = refreshMonths(periodRange(draft, currentMonth), currentMonth, earliest);
  const tooMany = list.length > MAX_REFRESH_MONTHS;
  const can = list.length > 0 && !tooMany && !busy;
  const submit = () => {
    if (can) onConfirm(list[0], list.at(-1)!);
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!isConfirmHotkey(hotkeyEventFrom(event))) return;
    if (hotkeyFromPopup(event.target as HTMLElement)) return;
    event.preventDefault();
    event.stopPropagation();
    submit();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => (busy ? undefined : onOpenChange(o))}>
      <DialogContent onKeyDown={onKeyDown}>
        <DialogHeader>
          <DialogIcon tone="default" icon={RefreshCw} />
          <DialogTitle>Обновить отчёты Quick Resto</DialogTitle>
          <DialogDescription>
            Алкоголь, постоянные гости и средний чек будут запрошены заново за выбранный период.
          </DialogDescription>
        </DialogHeader>
        <div className="rounded-[10px] border p-1">
          <PeriodFields
            value={draft}
            onChange={setDraft}
            months={months}
            currentMonth={currentMonth}
          />
        </div>
        <p className={cn("text-sm", tooMany ? "text-destructive" : "text-muted-foreground")}>
          {tooMany
            ? `За один раз — не больше ${MAX_REFRESH_MONTHS} месяцев. Сузьте период.`
            : list.length === 0
              ? "В этом периоде ещё нет завершённых месяцев."
              : `Будет запрошено: ${countRu(list.length, "месяц", "месяца", "месяцев")}. Отчёты считаются в очереди по одному и могут занять ${list.length > 1 ? `часы (примерно ${reportsWaitHours(list.length)} ч)` : "около часа"} — страницу можно закрыть, результат появится сам.`}
        </p>
        <DialogFooter hint={<DialogHotkeyHint keys={["⌘", "↵"]} label="обновить" />}>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Отмена
          </Button>
          <Button type="button" onClick={submit} disabled={!can}>
            {busy && <Loader2 className="mr-2 size-4 animate-spin" />}
            {busy ? "Запрашиваем…" : "Обновить"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
