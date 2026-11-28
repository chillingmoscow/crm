"use client";

import { useCallback, useMemo, useState, type CSSProperties, type MouseEvent } from "react";
import type { HallDayReservation } from "@/lib/hall/map";
import { formatTimer } from "@/lib/hall/card";
import { hallGroups } from "@/lib/hall/overview";
import { reservationBadge } from "@/lib/hall/reservations";
import { formatClock } from "@/lib/hall/time";
import {
  barBox, minuteAtX, pct, rangeHours, slotAt, tableBars, timelineRange,
  type BarKind, type TimelineBar, type TimelineRange,
} from "@/lib/hall/timeline";
import type { HallTable } from "@/lib/hall/types";
import { countRu } from "@/lib/format/plural";
import { cn } from "@/lib/utils";
import { useHall, type TableFit } from "./hall-context";
import { NO_GUEST, firstName, guestCount } from "./table-card";
import { useWideScreen } from "./use-reservation-actions";

/** Ширина колонки столов: на телефоне уже, таймлайн там прокручивается вбок внутри себя. */
const LABEL_VAR = "[--tl-label:112px] md:[--tl-label:200px]";

const BAR_KIND: Record<BarKind, string> = {
  seated: "bg-foreground text-background",
  booked: "border-brand/20 bg-brand/10 text-brand",
  late: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  done: "bg-muted text-muted-foreground",
};

/** Переработка: штриховка цветом ошибки поверх хвоста плашки. */
const OVER_STYLE: CSSProperties = {
  backgroundImage:
    "repeating-linear-gradient(135deg, hsl(var(--destructive) / 0.75) 0 4px, hsl(var(--destructive) / 0.45) 4px 8px)",
};

/** Стол закрыт на сегодня: дорожка в косую полоску. */
const CLOSED_STYLE: CSSProperties = {
  backgroundImage: "repeating-linear-gradient(135deg, hsl(var(--muted) / 0.7) 0 6px, transparent 6px 12px)",
};

const HALL_ROW_STYLE: CSSProperties = {
  background: "linear-gradient(hsl(var(--muted) / 0.4), hsl(var(--muted) / 0.4)), hsl(var(--card))",
};

type Slot = { tableId: string; startMin: number; endMin: number };

/**
 * Вид «Таймлайн»: строки-столы по залам, часы рабочего вечера (14:00–03:00,
 * шире — по броням), красная линия «сейчас» (только сегодня). Плашки по
 * статусу: сидят — тёмные, бронь — голубая, опаздывают — янтарная, ушли —
 * серая; переработка заштрихована; бронь на несколько столов — на каждом.
 * Наведение на свободное место — пунктирная заготовка «+ 21:30» (шаг 30 мин),
 * клик — «Новая бронь» с этим столом и временем; клик по плашке — выбор брони.
 * Подбор стола гасит неподходящие строки и показывает подходящий отрезок.
 * На телефоне — только просмотр, прокрутка вбок внутри таймлайна.
 */
export function TimelineView() {
  const hall = useHall();
  const { day, scope, nowMin, isToday, fits, finder, selectedReservationId, selectReservation, openBooking } = hall;
  const wide = useWideScreen();
  // В прошедший день новую бронь не заводят: заготовки под указателем там нет.
  const canBook = day.canManage && wide && day.businessDate >= hall.today;
  const [hover, setHover] = useState<Slot | null>(null);

  const range = useMemo(
    () => timelineRange(scope.reservations, nowMin, day.dayStartHour, isToday),
    [scope.reservations, nowMin, day.dayStartHour, isToday],
  );
  const hours = useMemo(() => rangeHours(range), [range]);
  const groups = useMemo(() => hallGroups(day.halls, scope.tables, hall.hallId), [day.halls, scope.tables, hall.hallId]);
  const nowVisible = isToday && nowMin >= range.from && nowMin <= range.to;
  const nowShare = pct(nowMin, range) / 100;

  const track = useCallback((t: HallTable, e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("[data-bar]")) {
      setHover((h) => (h ? null : h));
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const minute = minuteAtX(e.clientX - rect.left, rect.width, range);
    const slot = slotAt(minute, t, day.reservations, { nowMin, isToday, range });
    setHover((h) => {
      if (!slot) return h ? null : h;
      if (h && h.tableId === t.id && h.startMin === slot.startMin && h.endMin === slot.endMin) return h;
      return { tableId: t.id, ...slot };
    });
  }, [range, day.reservations, nowMin, isToday]);

  const book = useCallback((t: HallTable, e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("[data-bar],button")) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const minute = minuteAtX(e.clientX - rect.left, rect.width, range);
    const slot = slotAt(minute, t, day.reservations, { nowMin, isToday, range });
    if (slot) openBooking({ tableIds: [t.id], startMin: slot.startMin });
  }, [range, day.reservations, nowMin, isToday, openBooking]);

  if (scope.tables.length === 0) {
    return <p className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">В этом зале нет столов</p>;
  }

  let barIndex = 0;

  return (
    <div className={cn("min-w-0 rounded-lg border bg-card max-md:overflow-x-auto", LABEL_VAR)}>
      <div className="relative max-md:min-w-[720px]">
        {/* Шапка с часами закреплена к окну (на широком экране над таймлайном нет прокрутки). */}
        <div className="grid grid-cols-[var(--tl-label)_1fr] rounded-t-lg border-b bg-card md:sticky md:top-0 md:z-20">
          <div className="border-r bg-card max-md:sticky max-md:left-0 max-md:z-20" />
          <div className="relative h-9" aria-hidden>
            {hours.map((h) => (
              <span
                key={h}
                className={cn(
                  "absolute top-2.5 -translate-x-1/2 text-xs tabular-nums text-muted-foreground",
                  // Подпись часа под отметкой «сейчас» закрыта ею — убираем, чтобы не торчала по краям.
                  // Левый край оси не подписываем: подпись легла бы на колонку столов.
                  (h === range.from || (nowVisible && Math.abs(h - nowMin) < 25)) && "invisible",
                )}
                style={{ left: `${pct(h, range)}%` }}
              >
                {formatClock(h)}
              </span>
            ))}
            {nowVisible && (
              <span
                className="absolute top-2 z-10 -translate-x-1/2 rounded-full bg-destructive px-1.5 text-xs font-semibold tabular-nums leading-5 text-destructive-foreground"
                style={{ left: `${nowShare * 100}%` }}
              >
                {formatClock(nowMin)}
              </span>
            )}
          </div>
        </div>

        <div key={hall.hallId ?? "all"} className="relative overflow-clip rounded-b-lg [&>div:last-child>div:last-child>*]:border-b-0" role="list" aria-label="Столы и брони по времени">
          {/* Линия «сейчас» — первой: последним в списке остаётся стол (у него нет нижней границы). */}
          {nowVisible && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-y-0 z-[3] w-0.5 -translate-x-1/2 bg-destructive"
              style={{ left: `calc(var(--tl-label) + (100% - var(--tl-label)) * ${nowShare})` }}
            />
          )}
          {groups.map((g) => (
            <div key={g.id} role="presentation">
              {g.name && (
                <div
                  // Непрозрачный фон (muted/40 поверх card): на телефоне строка зала закрывает линию «сейчас».
                  className="flex h-10 items-center border-b px-3.5 text-[13px] max-md:relative max-md:z-[4]"
                  style={HALL_ROW_STYLE}
                  role="presentation"
                >
                  <span className="flex gap-2 max-md:sticky max-md:left-3.5">
                    <span className="font-medium">{g.name}</span>
                    <span className="text-muted-foreground">{countRu(g.tables.length, "стол", "стола", "столов")}</span>
                  </span>
                </div>
              )}
              {g.tables.map((t) => {
                const bars = tableBars(t, day.reservations, nowMin, isToday);
                const startIndex = barIndex;
                barIndex += bars.length;
                return (
                  <TimelineRow
                    key={t.id}
                    table={t}
                    bars={bars}
                    barDelay={startIndex}
                    range={range}
                    hoursCount={hours.length}
                    fit={fits?.get(t.id)}
                    finder={finder}
                    slot={hover?.tableId === t.id ? hover : null}
                    canBook={canBook}
                    interactive={wide}
                    selectedId={selectedReservationId}
                    badgeOf={(r) => reservationBadge(r, day.reservations, nowMin, isToday).label}
                    nowMin={nowMin}
                    onMove={canBook ? (e) => track(t, e) : undefined}
                    onLeave={canBook ? () => setHover((h) => (h?.tableId === t.id ? null : h)) : undefined}
                    onBook={canBook ? (e) => book(t, e) : undefined}
                    onBookFit={canBook ? () => openBooking({ tableIds: [t.id], startMin: finder.startMin }) : undefined}
                    onSelect={selectReservation}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function TimelineRow({
  table,
  bars,
  barDelay,
  range,
  hoursCount,
  fit,
  finder,
  slot,
  canBook,
  interactive,
  selectedId,
  badgeOf,
  nowMin,
  onMove,
  onLeave,
  onBook,
  onBookFit,
  onSelect,
}: {
  table: HallTable;
  bars: TimelineBar<HallDayReservation>[];
  barDelay: number;
  range: TimelineRange;
  hoursCount: number;
  fit: TableFit | undefined;
  finder: { startMin: number; durationMin: number };
  slot: Slot | null;
  canBook: boolean;
  /** Плашки нажимаются (широкий экран, после гидратации). */
  interactive: boolean;
  selectedId: string | null;
  badgeOf: (r: HallDayReservation) => string;
  nowMin: number;
  onMove?: (e: MouseEvent<HTMLDivElement>) => void;
  onLeave?: () => void;
  onBook?: (e: MouseEvent<HTMLDivElement>) => void;
  onBookFit?: () => void;
  onSelect: (id: string) => void;
}) {
  const closed = table.closedToday;
  const dim = fit !== undefined && !fit.ok;
  const fitBox = fit?.ok
    ? { left: pct(finder.startMin, range), right: pct(finder.startMin + finder.durationMin, range) }
    : null;
  const lane: CSSProperties = closed
    ? CLOSED_STYLE
    : {
        // Вертикальные линии часов: ось всегда от целого часа.
        backgroundImage: "linear-gradient(to right, hsl(var(--border) / 0.6) 1px, transparent 1px)",
        backgroundSize: `${100 / Math.max(1, hoursCount)}% 100%`,
      };

  return (
    <div
      role="listitem"
      aria-label={`Стол ${table.code}`}
      className={cn(
        // Граница — у каждой ячейки, а не у строки: на телефоне закреплённый номер стола
        // закрывает и её, и линия «сейчас» не просвечивает между строками.
        "grid grid-cols-[var(--tl-label)_1fr] transition-opacity duration-300 ease-[var(--ease-soft)]",
        dim && "opacity-40",
      )}
    >
      {/* На телефоне таймлайн прокручивается вбок, а номер стола остаётся на месте. */}
      <div className="flex h-[52px] min-w-0 items-center gap-2 border-b border-r bg-card px-3.5 max-md:sticky max-md:left-0 max-md:z-[4]">
        <span className="min-w-6 text-sm font-semibold tabular-nums">{table.code}</span>
        <span className="min-w-0 truncate text-[13px] text-muted-foreground">{table.name}</span>
      </div>
      <div
        className={cn("relative h-[52px] border-b", canBook && !closed && "cursor-copy")}
        style={lane}
        onMouseMove={closed ? undefined : onMove}
        onMouseLeave={onLeave}
        onClick={closed ? undefined : onBook}
      >
        {bars.map((bar, i) => (
          <Bar
            key={bar.r.id}
            bar={bar}
            range={range}
            delay={barDelay + i}
            interactive={interactive}
            selected={selectedId === bar.r.id}
            status={badgeOf(bar.r)}
            nowMin={nowMin}
            onSelect={onSelect}
          />
        ))}
        {fitBox && (
          <SlotBox
            left={fitBox.left}
            width={fitBox.right - fitBox.left}
            label={`+ бронь ${formatClock(finder.startMin)}`}
            onClick={onBookFit}
          />
        )}
        {slot && !fitBox && (
          <SlotBox
            left={pct(slot.startMin, range)}
            width={pct(slot.endMin, range) - pct(slot.startMin, range)}
            label={`+ ${formatClock(slot.startMin)}`}
          />
        )}
      </div>
    </div>
  );
}

/** Пунктирная заготовка брони: под указателем или подходящий отрезок подбора. */
function SlotBox({ left, width, label, onClick }: { left: number; width: number; label: string; onClick?: () => void }) {
  const className = cn(
    "absolute inset-y-2 z-[2] flex items-center overflow-hidden whitespace-nowrap rounded-md border-[1.5px] border-dashed border-brand bg-brand/5 px-2 text-xs font-medium text-brand",
    !onClick && "pointer-events-none",
  );
  const style = { left: `${left}%`, width: `${width}%` };
  if (onClick) {
    return (
      <button type="button" className={cn(className, "outline-none focus-visible:ring-2 focus-visible:ring-ring")} style={style} onClick={onClick}>
        {label}
      </button>
    );
  }
  return (
    <span className={className} style={style} aria-hidden>
      {label}
    </span>
  );
}

function Bar({
  bar,
  range,
  delay,
  interactive,
  selected,
  status,
  nowMin,
  onSelect,
}: {
  bar: TimelineBar<HallDayReservation>;
  range: TimelineRange;
  delay: number;
  interactive: boolean;
  selected: boolean;
  status: string;
  nowMin: number;
  onSelect: (id: string) => void;
}) {
  const { r, kind } = bar;
  const box = barBox(bar, range);
  const name = r.guest?.name ?? NO_GUEST;
  const times = `${formatClock(r.startMin)}–${formatClock(r.startMin + r.durationMin)}`;
  const label = [
    r.guest ? firstName(r.guest) : "Без брони",
    String(r.partySize),
    kind === "seated" ? formatTimer(nowMin - (r.arrivedMin ?? r.startMin)) : null,
    kind === "late" ? "опаздывают" : null,
  ].filter(Boolean).join(" · ");
  const className = cn(
    "chart-bar-grow-x absolute inset-y-2 z-[1] flex items-center overflow-hidden whitespace-nowrap rounded-md border border-transparent px-2.5 text-xs font-medium tabular-nums",
    "transition-[filter,box-shadow] duration-200 ease-[var(--ease-soft)]",
    BAR_KIND[kind],
    interactive && "cursor-pointer outline-none hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring",
    selected && "ring-2 ring-brand ring-offset-1 ring-offset-card",
  );
  const style: CSSProperties = {
    left: `${box.left}%`,
    width: `${box.width}%`,
    animationDelay: `${Math.min(delay, 20) * 20}ms`,
  };
  const content = (
    <>
      <span className="relative z-[1] truncate">{label}</span>
      {box.over > 0 && <span aria-hidden className="absolute inset-y-0 right-0" style={{ ...OVER_STYLE, width: `${box.over}%` }} />}
    </>
  );
  const tip = `${name}, ${times}`;
  const sub = `${guestCount(r.partySize)} · ${status}`;
  if (!interactive) {
    return (
      <div data-bar className={className} style={style} data-tip={tip} data-tip-sub={sub} role="img" aria-label={`${tip}, ${sub}`}>
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      data-bar
      className={className}
      style={style}
      data-tip={tip}
      data-tip-sub={sub}
      aria-label={`${tip}, ${sub}`}
      aria-pressed={selected}
      onClick={() => onSelect(r.id)}
    >
      {content}
    </button>
  );
}
