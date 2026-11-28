"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Crown, Gamepad2, Minus, Plus } from "lucide-react";
import { ExpandPanel } from "@/components/shared/overview-toggle";
import { TimeCombobox } from "@/components/shared/time-combobox";
import { Button } from "@/components/ui/button";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { unwrapAction } from "@/lib/actions/result";
import { pluralRu } from "@/lib/format/plural";
import {
  addDays, addMonths, durationOptions, monthCells, monthOf, monthTitle, shortDate, startAllowed, startOptions, weekChips,
} from "@/lib/hall/booking";
import { formatClock, formatDuration, parseClock, parseDuration } from "@/lib/hall/time";
import { cn } from "@/lib/utils";
import { loadHallMonth } from "./hall-actions";

/** Дальше этого база бронь не примет (`crm_hall_ts`: до 400 дней). */
const MAX_AHEAD_DAYS = 399;
const WEEK_DAYS = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"];
const MAX_PARTY = 60;

export type WhenValue = {
  date: string;
  startMin: number | null;
  durationMin: number;
  partySize: number;
  console: boolean;
  vip: boolean;
};

/**
 * Шаг «Когда»: дата (неделя кнопками и «Другая» — календарь с точками на
 * днях с бронями), «Придут в» и «Продолжительность» (варианты и свой ввод,
 * время ухода — внутри поля продолжительности), «Сколько гостей»,
 * «Пожелания к столу». Подсказок, которые появляются и сдвигают блоки, нет.
 */
export function BookingStepWhen({
  value,
  onChange,
  today,
  nowToday,
  dayStartHour,
}: {
  value: WhenValue;
  onChange: (patch: Partial<WhenValue>) => void;
  today: string;
  /** «Сейчас» в минутах сегодняшнего рабочего дня. */
  nowToday: number;
  /** Начало рабочего дня заведения: «0730» при 9 — ночь (+1440), а не утро. */
  dayStartHour: number;
}) {
  const week = weekChips(today);
  const beyondWeek = !week.some((d) => d.date === value.date);
  const [calendar, setCalendar] = useState(false);
  const isToday = value.date === today;
  const now = isToday ? nowToday : null;

  const pickDate = (date: string) => {
    // Сегодня прошедшее время не подходит — выбрать заново.
    const patch: Partial<WhenValue> = { date };
    if (date === today && value.startMin !== null && !startAllowed(value.startMin, nowToday)) patch.startMin = null;
    onChange(patch);
  };

  const parseStart = useCallback(
    (text: string) => {
      const m = parseClock(text, dayStartHour);
      return m !== null && startAllowed(m, now) ? m : null;
    },
    [now, dayStartHour],
  );

  return (
    <>
      <DrawerSection title="Дата">
        <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-8">
          {week.map((d) => (
            <DayButton key={d.date} on={value.date === d.date} onClick={() => { pickDate(d.date); setCalendar(false); }}>
              <span className="text-xs leading-tight opacity-70">{d.top}</span>
              <span className="text-base font-semibold leading-tight tabular-nums">{d.day}</span>
            </DayButton>
          ))}
          <DayButton on={beyondWeek || calendar} aria-expanded={calendar} onClick={() => setCalendar((c) => !c)}>
            <CalendarDays className="size-4" />
            <span className="text-[13px] font-semibold leading-tight">{beyondWeek ? shortDate(value.date) : "Другая"}</span>
          </DayButton>
        </div>
        <ExpandPanel open={calendar}>
          <MonthCalendar
            active={calendar}
            today={today}
            selected={value.date}
            onPick={(date) => {
              pickDate(date);
              setCalendar(false);
            }}
          />
        </ExpandPanel>
      </DrawerSection>

      <DrawerSection title="Время">
        <div className="grid grid-cols-2 gap-3">
          <TimeCombobox
            label="Придут в"
            placeholder="Например, 23:10"
            inputMode="numeric"
            value={value.startMin}
            onChange={(startMin) => onChange({ startMin })}
            options={startOptions(now)}
            parse={parseStart}
            format={formatClock}
          />
          <TimeCombobox
            label="Продолжительность"
            placeholder="3 ч"
            inputMode="decimal"
            value={value.durationMin}
            onChange={(durationMin) => onChange({ durationMin })}
            options={durationOptions(value.startMin)}
            parse={parseDuration}
            format={formatDuration}
            suffix={value.startMin !== null ? `до ${formatClock(value.startMin + value.durationMin)}` : null}
          />
        </div>
      </DrawerSection>

      <DrawerSection title="Сколько гостей">
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon"
            aria-label="Меньше гостей"
            disabled={value.partySize <= 1}
            onClick={() => onChange({ partySize: Math.max(1, value.partySize - 1) })}
          >
            <Minus />
          </Button>
          <span className="w-14 text-center text-xl font-semibold tabular-nums" aria-live="polite">
            {value.partySize}
          </span>
          <Button
            variant="outline"
            size="icon"
            aria-label="Больше гостей"
            disabled={value.partySize >= MAX_PARTY}
            onClick={() => onChange({ partySize: Math.min(MAX_PARTY, value.partySize + 1) })}
          >
            <Plus />
          </Button>
          <span className="ml-1 text-sm text-muted-foreground">{pluralRu(value.partySize, "гость", "гостя", "гостей")}</span>
        </div>
      </DrawerSection>

      <DrawerSection title="Пожелания к столу">
        <div className="flex flex-wrap gap-2">
          <Toggle pressed={value.console} onClick={() => onChange({ console: !value.console })}>
            <Gamepad2 />
            PlayStation
          </Toggle>
          <Toggle pressed={value.vip} onClick={() => onChange({ vip: !value.vip })}>
            <Crown />
            VIP-комната
          </Toggle>
        </div>
      </DrawerSection>
    </>
  );
}

function DayButton({
  on,
  onClick,
  children,
  ...rest
}: {
  on: boolean;
  onClick: () => void;
  children: ReactNode;
  "aria-expanded"?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={rest["aria-expanded"] === undefined ? on : undefined}
      aria-expanded={rest["aria-expanded"]}
      onClick={onClick}
      className={cn(
        "flex h-14 min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg border bg-card px-1 transition-colors duration-200",
        "hover:border-foreground/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        on && "border-foreground bg-foreground text-background hover:border-foreground",
      )}
    >
      {children}
    </button>
  );
}

function Toggle({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "transition-colors duration-200",
        pressed ? "border-brand bg-brand/10 text-brand hover:bg-brand/15 hover:text-brand" : "text-muted-foreground",
      )}
    >
      {children}
    </Button>
  );
}

/**
 * Календарь месяца: прошедшие дни выключены, точка под числом — в этот день
 * уже есть брони (`loadHallMonth`, по месяцу один запрос при раскрытом
 * календаре, ответы запоминаются).
 */
function MonthCalendar({
  active,
  today,
  selected,
  onPick,
}: {
  /** Календарь раскрыт: только тогда читаем точки — панель не зовёт сервер при открытии. */
  active: boolean;
  today: string;
  selected: string;
  onPick: (date: string) => void;
}) {
  const [month, setMonth] = useState(() => monthOf(selected));
  const [loads, setLoads] = useState<Record<string, Record<string, number>>>({});
  const asked = useRef(new Set<string>());
  const last = addDays(today, MAX_AHEAD_DAYS);

  useEffect(() => {
    if (!active || asked.current.has(month)) return;
    asked.current.add(month);
    void loadHallMonth(`${month}-01`).then((res) => {
      try {
        const rows = unwrapAction(res);
        setLoads((prev) => ({ ...prev, [month]: Object.fromEntries(rows.map((r) => [r.date, r.count])) }));
      } catch {
        // Без точек календарь всё равно работает; следующее открытие месяца спросит снова.
        asked.current.delete(month);
      }
    });
  }, [active, month]);

  const counts = loads[month] ?? {};
  const canPrev = month > monthOf(today);
  const canNext = month < monthOf(last);

  return (
    <div className="pt-3">
      <div className="max-w-[340px] rounded-[10px] border p-3">
        <div className="mb-1.5 flex items-center justify-between">
          <Button variant="ghost" size="icon" className="size-8" aria-label="Прошлый месяц" disabled={!canPrev} onClick={() => setMonth((m) => addMonths(m, -1))}>
            <ChevronLeft />
          </Button>
          <span className="text-sm font-semibold" aria-live="polite">{monthTitle(month)}</span>
          <Button variant="ghost" size="icon" className="size-8" aria-label="Следующий месяц" disabled={!canNext} onClick={() => setMonth((m) => addMonths(m, 1))}>
            <ChevronRight />
          </Button>
        </div>
        <div className="grid grid-cols-7 gap-0.5 text-center">
          {WEEK_DAYS.map((d) => (
            <span key={d} className="py-1 text-xs text-muted-foreground">{d}</span>
          ))}
          {monthCells(month).map((c, i) => {
            if (!c) return <span key={`e${i}`} />;
            const load = counts[c.date] ?? 0;
            const off = c.date < today || c.date > last;
            const on = c.date === selected;
            return (
              <button
                key={c.date}
                type="button"
                disabled={off}
                aria-pressed={on}
                aria-label={load ? `${c.day}, броней: ${load}` : String(c.day)}
                onClick={() => onPick(c.date)}
                className={cn(
                  "relative h-9 rounded-md text-[13px] font-medium tabular-nums transition-colors duration-150",
                  "hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:text-muted-foreground/50",
                  c.date === today && "font-semibold text-brand",
                  on && "bg-foreground text-background hover:bg-foreground",
                )}
              >
                {c.day}
                {load > 0 && (
                  <i
                    aria-hidden
                    className={cn("absolute bottom-1 left-1/2 size-1 -translate-x-1/2 rounded-full bg-amber-500", on && "bg-background")}
                    style={{ opacity: Math.min(1, 0.35 + load * 0.15) }}
                  />
                )}
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">Точка под числом: на этот день уже есть брони</p>
      </div>
    </div>
  );
}
