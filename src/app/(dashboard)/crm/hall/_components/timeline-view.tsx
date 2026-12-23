"use client";

import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { Check, Clock, MoveRight } from "lucide-react";
import { partyText } from "@/lib/hall/cash-seating";
import type { HallDayReservation } from "@/lib/hall/map";
import { formatTimer } from "@/lib/hall/card";
import { cashierText } from "@/lib/hall/open-orders";
import { hallGroups } from "@/lib/hall/overview";
import { reservationBadge } from "@/lib/hall/reservations";
import { formatClock } from "@/lib/hall/time";
import {
  barBox, barLanes, minuteAtX, openScrollLeft, pct, rangeHours, slotAt, tableBars, timelineRange,
  type BarKind, type TimelineBar, type TimelineRange,
} from "@/lib/hall/timeline";
import type { HallTable } from "@/lib/hall/types";
import { countRu } from "@/lib/format/plural";
import { cn } from "@/lib/utils";
import { useHall, type TableFit } from "./hall-context";
import { EventMark, NO_GUEST, firstName } from "./table-card";
import { isEvent } from "@/lib/hall/event";
import { usePointerMenu, useReservationMenu } from "./action-menu";
import { useReservationActions, useWideScreen } from "./use-reservation-actions";
import { LateArrivalDialog } from "./late-arrival-dialog";

/**
 * Ширина колонки столов. Уже 1024px (телефон и планшет: рядом с открытым меню на вечер
 * оставалось бы ~20px на час) она узкая, а таймлайн прокручивается вбок внутри себя.
 */
const LABEL_VAR = "[--tl-label:112px] lg:[--tl-label:200px]";

/**
 * Плашки — в палитре статусов (`statusTones`): мягкая заливка и читаемый текст. Состояния
 * различаются не только цветом: сидят — полоса слева и таймер, опаздывают — пунктир и часы,
 * завершены — галочка, пересадили — стрелка (`BAR_ICON`), просто резерв — без пометок.
 * Оттенок лежит поверх непрозрачного card: линия «сейчас» под плашкой не просвечивает.
 */
const BAR_KIND: Record<BarKind, string> = {
  seated: "border-foreground/20 border-l-[3px] border-l-foreground/60 bg-card [background-image:linear-gradient(hsl(var(--foreground)/0.08),hsl(var(--foreground)/0.08))] text-foreground dark:[background-image:linear-gradient(hsl(var(--foreground)/0.14),hsl(var(--foreground)/0.14))]",
  booked: "border-brand/20 bg-card [background-image:linear-gradient(hsl(var(--brand)/0.1),hsl(var(--brand)/0.1))] text-brand",
  late: "border-dashed border-amber-600/60 bg-card [background-image:linear-gradient(rgb(245_158_11/0.1),rgb(245_158_11/0.1))] text-amber-800 dark:text-amber-400",
  done: "bg-muted text-muted-foreground",
};

const barIcon = (bar: TimelineBar): ReactNode => {
  if (bar.moved) return <MoveRight aria-hidden />;
  if (bar.kind === "done") return <Check aria-hidden />;
  if (bar.kind === "late") return <Clock aria-hidden />;
  return null;
};

/**
 * Сидят (или сидели) сверх резерва — штриховка хвоста: жёлтая, красная — когда стол уже нужен
 * следующим, серая — у завершённых (история).
 */
const overStyle = (bar: TimelineBar): CSSProperties => {
  const color = bar.urgent ? "var(--destructive)" : bar.kind === "done" ? "var(--foreground)" : "38 92% 50%";
  // Подпись бывает длиннее срока и ложится на штриховку: сильнее — теряет контраст 4,5:1.
  const [strong, soft] = bar.kind === "done" ? [0.07, 0.02] : [0.45, 0.2];
  return { backgroundImage: `repeating-linear-gradient(135deg, hsl(${color} / ${strong}) 0 4px, hsl(${color} / ${soft}) 4px 8px)` };
};

/** Стол закрыт на сегодня: дорожка в косую полоску. */
const CLOSED_STYLE: CSSProperties = {
  backgroundImage: "repeating-linear-gradient(135deg, hsl(var(--muted) / 0.7) 0 6px, transparent 6px 12px)",
};

/** «Занят по кассе»: штриховка цветом текста — от открытия заказа до «сейчас», под плашками. */
const CASHIER_STYLE: CSSProperties = {
  backgroundImage: "repeating-linear-gradient(135deg, hsl(var(--foreground) / 0.12) 0 4px, transparent 4px 8px)",
};

const HALL_ROW_STYLE: CSSProperties = {
  background: "linear-gradient(hsl(var(--muted) / 0.4), hsl(var(--muted) / 0.4)), hsl(var(--card))",
};

/** Заготовка под указателем: стол, минута указателя, при которой она получилась, и сам отрезок. */
type Hover = { tableId: string; pointerMin: number; startMin: number; endMin: number };

/** Плашка с подписью статуса (для подсказки) — считается один раз на минуту, а не в каждой строке. */
type ViewBar = TimelineBar<HallDayReservation> & { status: string; lane: number; lanes: number };

const NO_BARS: ViewBar[] = [];

/**
 * Вид «Таймлайн»: строки-столы по залам, часы рабочего вечера (14:00–03:00,
 * шире — по броням), синяя линия «сейчас» (только сегодня). Плашки по
 * статусу (`BAR_KIND`); время сверх резерва заштриховано; бронь на несколько столов — на каждом.
 * Плашки — по занятости столов из базы (`stints`): пересаженные гости — на
 * новом столе с момента пересадки, на прежнем — серый отрезок до пересадки.
 * Наведение на свободное место — пунктирная заготовка «+ 21:30» (шаг 30 мин),
 * клик бронирует ровно её («Новая бронь» с этим столом и временем); нет
 * заготовки — клик ничего не делает. Клик по плашке — выбор брони.
 * Подбор стола гасит неподходящие строки и показывает подходящий отрезок —
 * тогда бронирует только он, заготовки под указателем нет.
 * Уже 1024px — прокрутка вбок внутри таймлайна; открывается он на «сейчас»
 * (`openScrollLeft`). На телефоне — только просмотр.
 */
export function TimelineView() {
  const hall = useHall();
  const { day, scope, nowMin, isToday, isPast, fits, finder, selectedReservationId, selectReservation, openBooking } = hall;
  const wide = useWideScreen();
  // В прошедший день новую бронь не заводят: заготовки под указателем там нет.
  const canBook = day.canManage && wide && !hall.isPast;
  // В режиме подбора бронирует только подходящий отрезок подбора.
  const pointerBooking = canBook && fits === null;
  const [hover, setHover] = useState<Hover | null>(null);
  const { arrive, finish, otherGuests, mergeActions, lateAsk, cashierDialog } = useReservationActions();
  const menuOf = useReservationMenu({ arrive, finish, otherGuests, mergeActions });
  const pointer = usePointerMenu();
  // Правая кнопка по плашке — те же действия, что в «Списке» и на карточке стола.
  const onBarMenu = (e: MouseEvent<HTMLDivElement>) => {
    if (!wide) return;
    const id = (e.target as Element).closest<HTMLElement>("[data-reservation-id]")?.dataset.reservationId;
    const r = id ? drawnRows.find((x) => x.id === id) : undefined;
    if (!r || r.carriedFrom) return;
    pointer.open(e, menuOf(r, day.tables.filter((t) => r.tableIds.includes(t.id))));
  };

  // Плашки по столам — на минуту «сейчас»; ось — по тем же броням, что нарисованы.
  // Посадки по кассе рисуются как «Сидят», но «куда поставить резерв» их не учитывает.
  const drawnRows = hall.occupancy;
  const barsByTable = useMemo(() => {
    const map = new Map<string, ViewBar[]>();
    for (const t of scope.tables) {
      const bars = tableBars(t, drawnRows, nowMin, isToday);
      const lanes = barLanes(bars);
      map.set(t.id, bars.map((b, i) => ({
        ...b, ...lanes[i], status: b.moved ? "пересадили за другой стол" : reservationBadge(b.r, drawnRows, nowMin, isToday, isPast).label,
      })));
    }
    return map;
  }, [scope.tables, drawnRows, nowMin, isToday, isPast]);
  const range = useMemo(() => {
    const drawn = new Map<string, HallDayReservation>();
    for (const bars of barsByTable.values()) for (const b of bars) drawn.set(b.r.id, b.r);
    return timelineRange([...drawn.values()], nowMin, day.dayStartHour, isToday);
  }, [barsByTable, nowMin, day.dayStartHour, isToday]);
  const hours = useMemo(() => rangeHours(range), [range]);
  const groups = useMemo(() => hallGroups(day.halls, scope.tables, hall.hallIds), [day.halls, scope.tables, hall.hallIds]);
  const nowVisible = isToday && nowMin >= range.from && nowMin <= range.to;
  const nowShare = pct(nowMin, range) / 100;

  // Видимая заготовка пересчитывается и по ходу часов: ушла в прошлое или стол заняли — пропадает.
  const hoverTable = hover ? scope.tables.find((t) => t.id === hover.tableId) : undefined;
  const visibleSlot = useMemo(() => {
    if (!pointerBooking || !hover || !hoverTable) return null;
    const slot = slotAt(hover.pointerMin, hoverTable, hall.occupancy, { nowMin, isToday, range });
    return slot ? { tableId: hover.tableId, ...slot } : null;
  }, [pointerBooking, hover, hoverTable, hall.occupancy, nowMin, isToday, range]);

  // Обработчики строк стабильны (строки мемоизированы): свежие данные — через ref.
  const latest = useRef({ range, reservations: hall.occupancy, nowMin, isToday, visibleSlot });
  latest.current = { range, reservations: hall.occupancy, nowMin, isToday, visibleSlot };

  const track = useCallback((t: HallTable, e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("[data-bar]")) {
      setHover((h) => (h ? null : h));
      return;
    }
    const { range, reservations, nowMin, isToday } = latest.current;
    const rect = e.currentTarget.getBoundingClientRect();
    const pointerMin = minuteAtX(e.clientX - rect.left, rect.width, range);
    const slot = slotAt(pointerMin, t, reservations, { nowMin, isToday, range });
    setHover((h) => {
      if (!slot) return h ? null : h;
      if (h && h.tableId === t.id && h.startMin === slot.startMin && h.endMin === slot.endMin) return h;
      return { tableId: t.id, pointerMin, ...slot };
    });
  }, []);

  const leave = useCallback((t: HallTable) => setHover((h) => (h?.tableId === t.id ? null : h)), []);

  // Клик бронирует ровно ту заготовку, что видна, и только если она под указателем
  // (та же, что получается в точке клика); иначе — ничего.
  const book = useCallback((t: HallTable, e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("[data-bar],button")) return;
    const { range, reservations, nowMin, isToday, visibleSlot } = latest.current;
    if (!visibleSlot || visibleSlot.tableId !== t.id) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const here = slotAt(minuteAtX(e.clientX - rect.left, rect.width, range), t, reservations, { nowMin, isToday, range });
    if (here && here.startMin === visibleSlot.startMin) openBooking({ tableIds: [t.id], startMin: visibleSlot.startMin });
  }, [openBooking]);

  // Из подбора — с его условиями: время, гости, продолжительность, PlayStation, VIP.
  const bookFit = useCallback(
    (t: HallTable) => openBooking({ tableIds: [t.id], ...finder }),
    [openBooking, finder],
  );

  // Задержка появления плашек — сквозная по всем строкам.
  const barDelays = useMemo(() => {
    const out = new Map<string, number>();
    let i = 0;
    for (const g of groups) for (const t of g.tables) {
      out.set(t.id, i);
      i += barsByTable.get(t.id)?.length ?? 0;
    }
    return out;
  }, [groups, barsByTable]);

  // Открыли таймлайн или другой день — прокрутить к «сейчас» (к первому резерву). Один раз на
  // день: фоновые обновления и ход часов прокрутку не трогают, иначе она вырывалась бы из-под пальца.
  const scrollRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const opening = useRef({ bars: barsByTable, nowMin, isToday, range });
  opening.current = { bars: barsByTable, nowMin, isToday, range };
  const empty = scope.tables.length === 0;
  useLayoutEffect(() => {
    const open = () => {
      const el = scrollRef.current;
      const lane = trackRef.current;
      if (!el || !lane) return;
      const o = opening.current;
      el.scrollLeft = openScrollLeft([...o.bars.values()].flat(), o.nowMin, o.isToday, o.range, lane.clientWidth);
      if (headRef.current) headRef.current.scrollLeft = el.scrollLeft;
    };
    open();
    // Повернули планшет: горизонтально прокрутки не было, вертикально открылось бы начало дня.
    const narrow = window.matchMedia("(max-width: 1023.98px)");
    const onTurn = () => narrow.matches && open();
    narrow.addEventListener("change", onTurn);
    return () => narrow.removeEventListener("change", onTurn);
  }, [day.businessDate, empty]);

  if (empty) {
    return <p className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">В этом зале нет столов</p>;
  }

  return (
    <div className={cn("min-w-0 rounded-lg border bg-card", LABEL_VAR)}>
      {/* Шапка с часами закреплена к окну. Уже 1024px столы прокручиваются вбок, а «липкое»
          внутри прокрутки к окну не липнет, — поэтому шапка снаружи и едет вслед за столами. */}
      <div ref={headRef} className="sticky top-0 z-20 rounded-t-lg max-lg:overflow-hidden">
        <div className="grid grid-cols-[var(--tl-label)_1fr] rounded-t-lg border-b bg-card max-lg:min-w-[720px]">
          <div className="border-r bg-card max-lg:sticky max-lg:left-0 max-lg:z-20" />
          <div ref={trackRef} className="relative h-9" aria-hidden>
            {hours.map((h) => (
              <span
                key={h}
                className={cn(
                  "absolute top-2.5 -translate-x-1/2 text-xs tabular-nums text-muted-foreground",
                  // Подпись часа под отметкой «сейчас» закрыта ею — убираем, чтобы не торчала по краям.
                  // Левый край оси не подписываем: подпись легла бы на колонку столов.
                  (h === range.from || (nowVisible && Math.abs(h - nowMin) < 55)) && "invisible",
                )}
                style={{ left: `${pct(h, range)}%` }}
              >
                {formatClock(h)}
              </span>
            ))}
            {nowVisible && (
              <span
                className="absolute top-2 z-10 -translate-x-1/2 rounded-full bg-brand px-1.5 text-xs font-semibold tabular-nums leading-5 text-brand-foreground"
                style={{ left: `${nowShare * 100}%` }}
              >
                {formatClock(nowMin)}
              </span>
            )}
          </div>
        </div>
      </div>

      <div
        ref={scrollRef}
        data-hall-scroll
        className="rounded-b-lg max-lg:overflow-x-auto"
        onScroll={(e) => {
          if (headRef.current) headRef.current.scrollLeft = e.currentTarget.scrollLeft;
        }}
      >
        <div
          key={hall.hallIds?.join(",") ?? "all"}
          className="relative overflow-clip rounded-b-lg max-lg:min-w-[720px] [&>div:last-child>div:last-child>*]:border-b-0"
          role="list"
          aria-label="Столы и резервы по времени"
          onContextMenu={onBarMenu}
        >
          {/* Линия «сейчас» — первой (последним в списке остаётся стол, у него нет нижней
              границы) и под плашками: подписи броней она не перечёркивает. */}
          {nowVisible && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-y-0 z-0 w-0.5 -translate-x-1/2 bg-brand"
              style={{ left: `calc(var(--tl-label) + (100% - var(--tl-label)) * ${nowShare})` }}
            />
          )}
          {groups.map((g) => (
            <div key={g.id} role="presentation">
              {g.name && (
                <div
                  // Непрозрачный фон (muted/40 поверх card): на телефоне строка зала закрывает линию «сейчас».
                  className="flex h-10 items-center border-b px-3.5 text-[13px] max-lg:relative max-lg:z-[4]"
                  style={HALL_ROW_STYLE}
                  role="presentation"
                >
                  <span className="flex gap-2 max-lg:sticky max-lg:left-3.5">
                    <span className="font-medium">{g.name}</span>
                    <span className="text-muted-foreground">{countRu(g.tables.length, "стол", "стола", "столов")}</span>
                  </span>
                </div>
              )}
              {g.tables.map((t) => (
                <TimelineRow
                  key={t.id}
                  table={t}
                  bars={barsByTable.get(t.id) ?? NO_BARS}
                  barDelay={barDelays.get(t.id) ?? 0}
                  range={range}
                  hoursCount={hours.length}
                  fit={fits?.get(t.id)}
                  finderStart={finder.startMin}
                  finderDuration={finder.durationMin}
                  slot={visibleSlot?.tableId === t.id ? visibleSlot : null}
                  pointerBooking={pointerBooking}
                  canBookFit={canBook}
                  interactive={wide}
                  selectedId={selectedReservationId}
                  nowMin={nowMin}
                  // Чеки сидящей компании — в её плашке; штриховка кассы — только когда за столом никто не записан.
                  cashierFrom={isToday && !drawnRows.some((r) => r.state === "seated" && r.tableIds.includes(t.id)) ? hall.cashier.get(t.id)?.openedMin ?? null : null}
                  cashierLabel={isToday && hall.cashier.has(t.id) ? cashierText(hall.cashier.get(t.id)!, day.timezone) : null}
                  onMove={track}
                  onLeave={leave}
                  onBook={book}
                  onBookFit={bookFit}
                  onSelect={selectReservation}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
      <LateArrivalDialog ask={lateAsk} />
      {cashierDialog}
      {pointer.element}
    </div>
  );
}

const TimelineRow = memo(function TimelineRow({
  table,
  bars,
  barDelay,
  range,
  hoursCount,
  fit,
  finderStart,
  finderDuration,
  slot,
  pointerBooking,
  canBookFit,
  interactive,
  selectedId,
  nowMin,
  cashierFrom,
  cashierLabel,
  onMove,
  onLeave,
  onBook,
  onBookFit,
  onSelect,
}: {
  table: HallTable;
  bars: ViewBar[];
  barDelay: number;
  range: TimelineRange;
  hoursCount: number;
  fit: TableFit | undefined;
  finderStart: number;
  finderDuration: number;
  /** Видимая заготовка под указателем на этом столе. */
  slot: { startMin: number; endMin: number } | null;
  /** Заготовка под указателем включена (есть право, широкий экран, не прошлое, подбор закрыт). */
  pointerBooking: boolean;
  /** Отрезок подбора нажимается — «Новая бронь». */
  canBookFit: boolean;
  /** Плашки нажимаются (широкий экран, после гидратации). */
  interactive: boolean;
  selectedId: string | null;
  nowMin: number;
  /** Открыт заказ на кассе (сегодня): с какой минуты дня — штриховая полоса до «сейчас». */
  cashierFrom: number | null;
  /** «Занят по кассе · 3 690 ₽ · 1 гость · с 17:42» — подпись и подсказка полосы. */
  cashierLabel: string | null;
  onMove: (t: HallTable, e: MouseEvent<HTMLDivElement>) => void;
  onLeave: (t: HallTable) => void;
  onBook: (t: HallTable, e: MouseEvent<HTMLDivElement>) => void;
  onBookFit: (t: HallTable) => void;
  onSelect: (id: string) => void;
}) {
  const closed = table.closedToday;
  const dim = fit !== undefined && !fit.ok;
  const fitBox = fit?.ok
    ? { left: pct(finderStart, range), right: pct(finderStart + finderDuration, range) }
    : null;
  const lane: CSSProperties = closed
    ? CLOSED_STYLE
    : {
        // Вертикальные линии часов: ось всегда от целого часа.
        backgroundImage: "linear-gradient(to right, hsl(var(--border) / 0.6) 1px, transparent 1px)",
        backgroundSize: `${100 / Math.max(1, hoursCount)}% 100%`,
      };
  const tracking = pointerBooking && !closed;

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
      {/* Таймлайн прокручивается вбок, а номер стола остаётся на месте. */}
      <div className="flex h-[52px] min-w-0 items-center gap-2 border-b border-r bg-card px-3.5 max-lg:sticky max-lg:left-0 max-lg:z-[4]">
        <span className="min-w-6 text-sm font-semibold tabular-nums">{table.code}</span>
        <span className="min-w-0 truncate text-[13px] text-muted-foreground">{table.name}</span>
      </div>
      <div
        className={cn("relative h-[52px] border-b", tracking && "cursor-copy")}
        style={lane}
        onMouseMove={tracking ? (e) => onMove(table, e) : undefined}
        onMouseLeave={tracking ? () => onLeave(table) : undefined}
        onClick={tracking ? (e) => onBook(table, e) : undefined}
      >
        {/* Надпись — только на пустой полосе: закрыли после завершённых броней — их плашки важнее. */}
        {closed && bars.length === 0 && (
          <span className="pointer-events-none absolute inset-y-0 left-3 right-3 flex items-center text-[13px] text-muted-foreground">
            <span className="min-w-0 truncate max-lg:sticky max-lg:left-[calc(var(--tl-label)+12px)]">
              {table.closedReason ? `Не используется · ${table.closedReason}` : "Не используется"}
            </span>
          </span>
        )}
        {cashierFrom !== null && cashierLabel && nowMin > cashierFrom && (
          <span
            className="pointer-events-none absolute inset-y-2 z-0 flex items-center overflow-clip whitespace-nowrap rounded-md border border-dashed border-foreground/25 px-2 text-xs text-muted-foreground"
            style={{ ...CASHIER_STYLE, left: `${pct(cashierFrom, range)}%`, width: `${pct(nowMin, range) - pct(cashierFrom, range)}%` }}
          >
            <span className="min-w-0 truncate max-lg:sticky max-lg:left-[calc(var(--tl-label)+8px)]">{cashierLabel}</span>
          </span>
        )}
        {bars.map((bar, i) => (
          <Bar
            // Номер в ключе: частые пересадки за одну минуту дают отрезки с одним началом.
            key={`${bar.r.id}:${bar.from}:${i}`}
            bar={bar}
            range={range}
            delay={barDelay + i}
            interactive={interactive}
            selected={selectedId === bar.r.id}
            nowMin={nowMin}
            onSelect={onSelect}
          />
        ))}
        {fitBox && (
          <SlotBox
            left={fitBox.left}
            width={fitBox.right - fitBox.left}
            label={`+ резерв ${formatClock(finderStart)}`}
            onClick={canBookFit ? () => onBookFit(table) : undefined}
          />
        )}
        {slot && (
          <SlotBox
            left={pct(slot.startMin, range)}
            width={pct(slot.endMin, range) - pct(slot.startMin, range)}
            label={`+ ${formatClock(slot.startMin)}`}
          />
        )}
      </div>
    </div>
  );
});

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
  nowMin,
  onSelect,
}: {
  bar: ViewBar;
  range: TimelineRange;
  delay: number;
  interactive: boolean;
  selected: boolean;
  nowMin: number;
  onSelect: (id: string) => void;
}) {
  const { r, kind, status } = bar;
  const box = barBox(bar, range);
  const event = isEvent(r);
  // Посадка по кассе без гостя.
  const cash = r.cash?.kind === "walk_in" && !r.guest;
  const name = r.guest?.name ?? (cash ? "Гость не указан" : NO_GUEST);
  const times = `${formatClock(r.startMin)}–${formatClock(r.startMin + r.durationMin)}`;
  const label = [
    r.guest ? firstName(r.guest) : cash ? "Касса" : "Без резерва",
    r.cash?.guestsUnknown ? null : String(r.partySize),
    kind === "seated" ? formatTimer(nowMin - (r.arrivedMin ?? r.startMin)) : null,
    kind === "late" ? "опаздывают" : null,
  ].filter(Boolean).join(" · ");
  const className = cn(
    "chart-bar-grow-x absolute inset-y-2 z-[1] flex items-center overflow-clip whitespace-nowrap rounded-md border border-transparent px-2.5 text-xs font-medium tabular-nums",
    "transition-[filter,box-shadow] duration-200 ease-[var(--ease-soft)]",
    BAR_KIND[kind],
    interactive && "cursor-pointer outline-none hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring",
    selected && "ring-2 ring-brand ring-offset-1 ring-offset-card",
    bar.lanes > 2 && "text-[11px] leading-none",
  );
  // Несколько компаний за столом (499): пересекающиеся плашки делят высоту строки (44 из 52 px).
  const split: CSSProperties | undefined = bar.lanes > 1
    ? { top: 4 + bar.lane * (44 / bar.lanes), height: 44 / bar.lanes - 1, bottom: "auto" }
    : undefined;
  const style: CSSProperties = {
    ...split,
    left: `${box.left}%`,
    width: `${box.width}%`,
    animationDelay: `${Math.min(delay, 20) * 20}ms`,
  };
  const icon = barIcon(bar);
  const content = (
    <>
      {/* Таймлайн открыт на «сейчас», а начало плашки ушло за номер стола — имя едет следом. */}
      <span className="relative z-[1] inline-flex min-w-0 items-center max-lg:sticky max-lg:left-[calc(var(--tl-label)+10px)]">
        {icon && <span className="mr-1 inline-flex shrink-0 [&_svg]:size-3">{icon}</span>}
        <span className="min-w-0 truncate">{label}</span>
        {/* Мероприятие — на каждом его столе. Едет вместе с именем, иначе имя легло бы на пометку. */}
        {/* Без своей подсказки (у плашки — своя, там и «Мероприятие»); ужимается первой — имя гостя
            остаётся читаемым, на короткой плашке от пометки остаётся значок. */}
        {event && <EventMark tip={false} icon className="ml-1.5 min-w-0 [flex-shrink:999]" />}
      </span>
      {box.over > 0 && <span aria-hidden className="absolute inset-y-0 right-0" style={{ ...overStyle(bar), width: `${box.over}%` }} />}
      {bar.cut && <span aria-hidden className="absolute inset-y-0 right-0 w-0.5 bg-foreground/50" />}
    </>
  );
  const tip = `${name}, ${times}`;
  const sub = `${event ? "Мероприятие · " : ""}${partyText(r)} · ${status}`;
  if (!interactive) {
    return (
      <div data-bar data-reservation-id={r.id} className={className} style={style} data-tip={tip} data-tip-sub={sub} role="img" aria-label={`${tip}, ${sub}`}>
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      data-bar
      data-reservation-id={r.id}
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
