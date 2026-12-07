"use client";

import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getCoreRowModel, useReactTable, type ColumnDef, type RowSelectionState, type SortingState } from "@tanstack/react-table";
import { Footprints, Instagram, MessageCircle, Phone, ReceiptText, Send } from "lucide-react";
import { DataTable, ROW_MENU_COLUMN_SIZE, TableRowMenu, useTableState, type TableRowMenuAction } from "@/components/shared/table";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatPhoneDisplay } from "@/lib/format/phone";
import { formatTimer } from "@/lib/hall/card";
import { cashTotalText, isCashRow } from "@/lib/hall/cash-seating";
import { shiftDayMinutes } from "@/lib/hall/booking";
import { guestVisitsText, type HallDayReservation } from "@/lib/hall/map";
import { cashierText } from "@/lib/hall/open-orders";
import { dateGroupTitle } from "@/lib/hall/period";
import { periodRows } from "@/lib/hall/period-rows";
import { doneCount, LIST_GROUP_TITLE, listGroup, listVisible, PAST_LIST_GROUP_TITLE, reservationBadge, reservationRows, type ListGroup } from "@/lib/hall/reservations";
import { formatClock } from "@/lib/hall/time";
import type { Channel, HallTable } from "@/lib/hall/types";
import { cn } from "@/lib/utils";
import { usePointerMenu, useReservationMenu } from "./action-menu";
import { useHall } from "./hall-context";
import { LateArrivalDialog } from "./late-arrival-dialog";
import { EventMark, GuestAvatar, GuestMarks, NO_GUEST } from "./table-card";
import { isEvent } from "@/lib/hall/event";
import { useReservationActions, useWideScreen } from "./use-reservation-actions";
import { useGuestPrefetch } from "./use-guest-prefetch";

const LABELS: Record<string, string> = {
  time: "Время",
  guest: "Гость",
  party: "Гостей",
  tables: "Стол",
  status: "Статус",
  channel: "Откуда",
  wishes: "Пожелания",
};

const COLUMNS = [
  { id: "time", defaultSize: 96 },
  { id: "guest", defaultSize: 320 },
  { id: "party", defaultSize: 80 },
  { id: "tables", defaultSize: 140 },
  { id: "status", defaultSize: 230 },
  { id: "channel", defaultSize: 150 },
  { id: "wishes", defaultSize: 200 },
];

// Столбец не уже своего заголовка (DS «Ширина столбца не уже его заголовка»).
const MIN_SIZE: Record<string, number> = {
  time: 76,
  guest: 140,
  party: 80,
  tables: 72,
  status: 96,
  channel: 92,
  wishes: 120,
};

/** Сортировка кликом по заголовку — внутри групп «Сейчас в зале» / «Ожидаем» / «Завершены». */
const SORTABLE = ["time", "guest", "party", "tables", "status", "channel"] as const;

/** Откуда бронь: подпись и значок (список, «Новая бронь»). */
export const CHANNEL: Record<Channel, { label: string; icon: ReactNode }> = {
  call: { label: "Звонок", icon: <Phone /> },
  telegram: { label: "Telegram", icon: <Send /> },
  whatsapp: { label: "WhatsApp", icon: <MessageCircle /> },
  instagram: { label: "Instagram", icon: <Instagram /> },
  walk_in: { label: "Без резерва", icon: <Footprints /> },
};

/** Строка списка: резерв; `listDate` — его дата в списке за период (у одного дня — нет). */
type ListRow = HallDayReservation & { listDate?: string };

type ListActions = {
  /** Ширина экрана позволяет действия (≥ 768px, после гидратации). */
  wide: boolean;
  canAct: boolean;
  /** Брони, у которых сейчас идёт «Пришли». */
  arriving: ReadonlySet<string>;
  tablesOf: (r: HallDayReservation) => HallTable[];
  /** Действия строки — те же, что по правой кнопке. */
  menuFor: (r: ListRow) => TableRowMenuAction[];
  /** Резервы той же даты — для «Заканчивают» в статусе. */
  sameDay: (r: ListRow) => HallDayReservation[];
  /** «Это он?» — «Да, пришёл» и «Нет». */
  arrive: (r: HallDayReservation) => void;
  decline: (r: HallDayReservation) => void;
  /** «Стол рассчитан» — «Закрыть стол» и «Ещё сидят». */
  close: (r: HallDayReservation) => void;
  keep: (r: HallDayReservation) => void;
};

/**
 * Быстро меняющееся (часы, «Пришли» в работе, выбор) ячейки читают из
 * контекстов, а не из замыканий: столбцы описаны один раз и не пересобираются.
 */
const ListActionsContext = createContext<ListActions | null>(null);

function useListActions(): ListActions {
  const value = useContext(ListActionsContext);
  if (!value) throw new Error("useListActions вызван вне ReservationsView");
  return value;
}

function TimeCell({ r }: { r: ListRow }) {
  const { selectedReservationId, selectReservation } = useHall();
  const { wide } = useListActions();
  const time = (
    <>
      <span className="block font-semibold tabular-nums">{formatClock(r.startMin)}</span>
      <span className="block text-xs tabular-nums text-muted-foreground">до {formatClock(r.startMin + r.durationMin)}</span>
    </>
  );
  // Первая ячейка — настоящая кнопка: строку выбирают и с клавиатуры.
  return wide ? (
    <button
      type="button"
      className="rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={`Резерв на ${formatClock(r.startMin)}: ${r.guest?.name ?? NO_GUEST}`}
      aria-pressed={selectedReservationId === r.id}
      onClick={() => selectReservation(r.id, undefined, r.listDate)}
    >
      {time}
    </button>
  ) : (
    <span className="block">{time}</span>
  );
}

/** Имя гостя в строке: с доступом к базе гостей — сразу полная карточка гостя (как на карточке стола). */
function GuestNameCell({ r }: { r: ListRow }) {
  const { canViewGuests, selectReservation } = useHall();
  const g = r.guest;
  const prefetch = useGuestPrefetch(g?.id);
  const className = cn("truncate font-medium", r.state === "cancelled" && "text-muted-foreground line-through");
  if (isCashRow(r)) return <span className="font-medium">Гость не указан</span>;
  if (!g || !canViewGuests) return <span className={className} data-tip={g?.name}>{g?.name ?? NO_GUEST}</span>;
  return (
    <button
      type="button"
      data-tip={g.name}
      className={cn(className, "min-w-0 rounded-sm text-left outline-none transition-colors duration-200 hover:text-brand focus-visible:ring-2 focus-visible:ring-ring")}
      onClick={(e) => {
        // Строка открывает резерв; имя — карточку гостя.
        e.stopPropagation();
        selectReservation(r.id, "guest", r.listDate);
      }}
      {...prefetch}
    >
      {g.name}
    </button>
  );
}

/**
 * Столы резерва: номера и названия. На столе ждущего или сидящего резерва открыт заказ на
 * кассе — вместо названий «Занят по кассе · 3 690 ₽ · 1 гость · с 17:42» (у нескольких
 * столов — с номером стола).
 */
function TablesCell({ r }: { r: ListRow }) {
  const ts = useListActions().tablesOf(r);
  const { cashier, day, today } = useHall();
  if (ts.length === 0) return <>—</>;
  const names = ts.map((t) => t.name).join(", ");
  // Посадка по кассе — сумма под номером стола, целиком.
  if (isCashRow(r)) {
    return (
      <span className="block min-w-0">
        <span className="block font-medium tabular-nums">{ts.map((t) => t.code).join(", ")}</span>
        <span className="block whitespace-normal text-xs tabular-nums text-foreground/80">{cashTotalText(r.cash.total)}</span>
      </span>
    );
  }
  // Открытые заказы кассы — только у сегодняшнего дня.
  const active = (r.state === "booked" || r.state === "seated") && (r.listDate ?? day.businessDate) === today;
  const orders = active ? ts.flatMap((t) => {
    const o = cashier.get(t.id);
    return o ? [ts.length > 1 ? `${t.code}: ${cashierText(o, day.timezone)}` : cashierText(o, day.timezone)] : [];
  }) : [];
  const caption = orders.length ? orders.join("; ") : null;
  return (
    <span className="block min-w-0">
      <span className="block truncate font-medium tabular-nums">{ts.map((t) => t.code).join(", ")}</span>
      {caption ? (
        <span className="flex min-w-0 items-center gap-1 text-xs text-foreground/80" data-tip={caption}>
          <ReceiptText className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate">{caption}</span>
        </span>
      ) : (
        <span className="block truncate text-xs text-muted-foreground" data-tip={names}>{names}</span>
      )}
    </span>
  );
}

/** Статус и таймер сидящих — от часов экрана (`useHall`), обновляется раз в минуту. */
function StatusCell({ r }: { r: ListRow }) {
  const { day, nowMin: screenNow, today, matches } = useHall();
  const { sameDay, canAct, wide, arriving, arrive, decline, close, keep } = useListActions();
  const match = r.state === "booked" ? matches.get(r.id) : undefined;
  // Дата строки и «сейчас» в минутах её рабочего дня (часы экрана считаются от дня на экране).
  const date = r.listDate ?? day.businessDate;
  const isToday = date === today;
  const nowMin = shiftDayMinutes(screenNow, day.businessDate, date);
  const badge = reservationBadge(r, sameDay(r), nowMin, isToday, date < today);
  const seatedNow = r.state === "seated" && isToday;
  const over = seatedNow && !isCashRow(r) && nowMin > r.startMin + r.durationMin;
  const elapsed = formatTimer(nowMin - (r.arrivedMin ?? r.startMin));
  // В списке за период заказы кассы не перечитываются — вопрос мог бы устареть.
  if (seatedNow && r.paid && r.listDate === undefined) {
    return (
      <span className="block min-w-0 whitespace-normal" onClick={(e) => e.stopPropagation()}>
        <span className="block text-[13px] font-medium leading-snug">Стол рассчитан. Закрыть?</span>
        {canAct && wide && (
          <span className="mt-1 flex flex-wrap gap-1">
            <Button size="sm" variant="outline" className="h-7" status={arriving.has(r.id) ? "pending" : undefined} onClick={() => close(r)}>
              Закрыть стол
            </Button>
            <Button size="sm" variant="ghost" className="h-7" disabled={arriving.has(r.id)} onClick={() => keep(r)}>
              Ещё сидят
            </Button>
          </span>
        )}
      </span>
    );
  }
  if (match) {
    return (
      <span className="block min-w-0 whitespace-normal" onClick={(e) => e.stopPropagation()}>
        <span className="block text-[13px] font-medium leading-snug">
          На кассе открыт заказ{match.openedMin === null ? "" : ` в ${formatClock(match.openedMin)}`}. Это он?
        </span>
        {canAct && wide && (
          <span className="mt-1 flex flex-wrap gap-1">
            <Button size="sm" variant="outline" className="h-7" status={arriving.has(r.id) ? "pending" : undefined} onClick={() => arrive(r)}>
              Да, пришёл
            </Button>
            <Button size="sm" variant="ghost" className="h-7" disabled={arriving.has(r.id)} onClick={() => decline(r)}>
              Нет
            </Button>
          </span>
        )}
      </span>
    );
  }
  return (
    <span className="flex min-w-0 items-center gap-2">
      <StatusBadge tone={badge.tone} className="min-w-0 truncate">{badge.label}</StatusBadge>
      {seatedNow && (
        <span
          className={cn("shrink-0 text-[13px] tabular-nums text-muted-foreground", over && "text-destructive")}
          aria-label={`Сидят ${elapsed}`}
        >
          {elapsed}
        </span>
      )}
    </span>
  );
}

/** «⋯» строки: «Пришли», «Изменить», «Не пришли», «Отменить резерв»… (на телефоне — нет). */
function ActionsCell({ r }: { r: ListRow }) {
  const { canAct, wide, menuFor } = useListActions();
  if (!canAct || !wide) return null;
  const actions = menuFor(r);
  if (actions.length <= 1) return null;
  return (
    <span className="flex justify-end" onClick={(e) => e.stopPropagation()}>
      <TableRowMenu actions={actions} label="Действия с резервом" />
    </span>
  );
}

const COLUMN_DEFS: ColumnDef<ListRow>[] = [
  {
    id: "time",
    header: LABELS.time,
    minSize: MIN_SIZE.time,
    cell: ({ row }) => <TimeCell r={row.original} />,
  },
  {
    id: "guest",
    header: LABELS.guest,
    minSize: MIN_SIZE.guest,
    cell: ({ row }) => {
      const r = row.original;
      const g = r.guest;
      const sub = g
        ? [g.phone && formatPhoneDisplay(g.phone), guestVisitsText(g.stats)].filter(Boolean).join(" · ")
        : "—";
      // «Часто опаздывает» — первым во второй строке (как «обычно опаздывает» на карточке
      // стола): в узкой колонке бейдж рядом с именем съедал само имя.
      const avgLate = Math.round(g?.stats.avgLate ?? 0);
      return (
        <span className="flex min-w-0 items-center gap-3">
          <GuestAvatar guest={g} />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <GuestNameCell r={r} />
              {g && <GuestMarks guest={g} />}
              {/* В узкой колонке пометка ужимается вместе с именем, а не вытесняет его. */}
              {isEvent(r) && <EventMark className="min-w-0 shrink" />}
            </span>
            <span className="block truncate text-xs tabular-nums text-muted-foreground">
              {g?.flags.oftenLate && (
                <span
                  className="text-amber-700 dark:text-amber-400"
                  data-tip={avgLate > 0 ? `Опаздывает в среднем на ${avgLate} мин` : undefined}
                >
                  Часто опаздывает{" · "}
                </span>
              )}
              {sub}
            </span>
          </span>
        </span>
      );
    },
  },
  {
    id: "party",
    header: LABELS.party,
    minSize: MIN_SIZE.party,
    cell: ({ row }) => row.original.partySize || "—",
  },
  {
    id: "tables",
    header: LABELS.tables,
    minSize: MIN_SIZE.tables,
    cell: ({ row }) => <TablesCell r={row.original} />,
  },
  {
    id: "status",
    header: LABELS.status,
    minSize: MIN_SIZE.status,
    cell: ({ row }) => <StatusCell r={row.original} />,
  },
  {
    id: "channel",
    header: LABELS.channel,
    minSize: MIN_SIZE.channel,
    cell: ({ row }) => {
      const c = isCashRow(row.original) ? { label: "Касса", icon: <ReceiptText /> } : CHANNEL[row.original.channel] ?? CHANNEL.call;
      return (
        <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground [&_svg]:size-4 [&_svg]:shrink-0">
          {c.icon}
          <span className="truncate">{c.label}</span>
        </span>
      );
    },
  },
  {
    id: "wishes",
    header: LABELS.wishes,
    minSize: MIN_SIZE.wishes,
    cell: ({ row }) => {
      const r = row.original;
      const deposit = r.deposit && r.deposit.final > 0 ? `Депозит ${r.deposit.final.toLocaleString("ru-RU")} ₽` : null;
      const text = [deposit, r.wishes].filter(Boolean).join(" · ");
      if (!text) return null;
      return (
        <span className="block truncate text-muted-foreground" data-tip={text}>
          {text}
        </span>
      );
    },
  },
  {
    id: "actions",
    size: ROW_MENU_COLUMN_SIZE,
    minSize: ROW_MENU_COLUMN_SIZE,
    maxSize: ROW_MENU_COLUMN_SIZE,
    enableResizing: false,
    cell: ({ row }) => <ActionsCell r={row.original} />,
  },
];

/**
 * «Список»: резервы дня выбранного зала таблицей, группами «Сейчас в зале» / «Ожидаем» /
 * «Завершены и отмены». С периодом (неделя, месяц, свой диапазон — `hall.period`) — резервы
 * всего периода, группы — по датам, внутри даты по времени. Клик по строке выбирает резерв
 * (`selectReservation`; резерв другой даты открывается в своём дне, период остаётся); у ждущих
 * сегодня — «Пришли» (как на карточке стола). На телефоне — карточки, только просмотр.
 */
export function ReservationsView() {
  const hall = useHall();
  const { scope, day, today, isToday, isPast, selectedReservationId, selectReservation, period, periodState, hallIds } = hall;
  const canAct = day.canManage;
  const wide = useWideScreen();
  const { arriving, arrive, decline, keepSeated, finish, lateAsk, cashierDialog } = useReservationActions();
  const menuOf = useReservationMenu({ arrive, finish });
  const pointer = usePointerMenu();
  const st = useTableState({ tableId: "hall-reservations.v1", columns: COLUMNS });

  // Столы: дня на экране и периода (у других дат бывают архивные).
  const periodTables = periodState.data?.tables;
  const tableById = useMemo(
    () => new Map([...(period ? (periodTables ?? []) : []), ...day.tables].map((t) => [t.id, t])),
    [day.tables, period, periodTables],
  );
  const tablesOf = useCallback(
    (r: HallDayReservation) => r.tableIds.map((id) => tableById.get(id)).filter((t): t is HallTable => t !== undefined),
    [tableById],
  );
  const [sorting, setSorting] = useState<SortingState>([]);
  // Строки: период — по датам; день — как есть (`listDate` нет).
  const { showDone, setShowDone } = hall;
  const all = useMemo<ListRow[]>(
    () => {
      if (!period) return reservationRows([...scope.reservations, ...hall.cash]);
      const rows: ListRow[] = periodRows(periodState.data, day, period, hallIds);
      // Посадки по кассе есть только у сегодняшнего дня.
      return period.from <= today && today <= period.to ? [...rows, ...hall.cash.map((r) => ({ ...r, listDate: today }))]
        .sort((a, b) => (a.listDate ?? "").localeCompare(b.listDate ?? "")) : rows;
    },
    [period, periodState.data, day, hallIds, scope.reservations, hall.cash, today],
  );
  // Завершённые и отменённые скрыты, пока их не включили (один день и период — одно правило).
  const base = useMemo(() => listVisible(all, showDone), [all, showDone]);
  const hiddenCount = showDone ? 0 : doneCount(all);
  const dateOf = useCallback((r: ListRow) => r.listDate ?? day.businessDate, [day.businessDate]);
  const groupOf = useCallback((r: ListRow) => (period ? dateOf(r) : listGroup(r)), [period, dateOf]);
  const byDate = useMemo(() => {
    const m = new Map<string, HallDayReservation[]>();
    for (const r of base) m.set(dateOf(r), [...(m.get(dateOf(r)) ?? []), r]);
    return m;
  }, [base, dateOf]);
  const sameDay = useCallback((r: ListRow) => byDate.get(dateOf(r)) ?? [], [byDate, dateOf]);
  const nowOf = useCallback((r: ListRow) => shiftDayMinutes(hall.nowMin, day.businessDate, dateOf(r)), [hall.nowMin, day.businessDate, dateOf]);
  const rows = useMemo(
    () => sortWithinGroups(
      base, sorting, tablesOf, groupOf,
      (r) => reservationBadge(r, sameDay(r), nowOf(r), dateOf(r) === today, dateOf(r) < today).label,
    ),
    [base, sorting, tablesOf, groupOf, sameDay, nowOf, dateOf, today],
  );
  const menuFor = useCallback((r: ListRow) => menuOf(r, tablesOf(r), r.listDate), [menuOf, tablesOf]);
  const actions = useMemo<ListActions>(
    () => ({
      wide, canAct, arriving, tablesOf, menuFor, sameDay,
      arrive: (r: HallDayReservation) => void arrive(r, tablesOf(r), undefined, true),
      decline: (r: HallDayReservation) => void decline(r),
      close: (r: HallDayReservation) => void finish(r, tablesOf(r)),
      keep: (r: HallDayReservation) => void keepSeated(r),
    }),
    [wide, canAct, arriving, tablesOf, menuFor, sameDay, arrive, decline, finish, keepSeated],
  );

  const rowSelection = useMemo<RowSelectionState>(
    () => (selectedReservationId ? { [selectedReservationId]: true } : {}),
    [selectedReservationId],
  );

  const table = useReactTable({
    data: rows,
    columns: COLUMN_DEFS,
    getRowId: (r) => r.id,
    state: { columnOrder: [...st.columnOrder, "actions"], columnSizing: st.columnSizing, rowSelection },
    enableRowSelection: true,
    onColumnSizingChange: st.setColumnSizing,
    getCoreRowModel: getCoreRowModel(),
    columnResizeMode: "onChange",
  });

  // Строка сменила место (гости пришли — из «Ожидаем» в «Сейчас в зале», сортировка) —
  // плавно доезжает с прежнего места и на миг подсвечивается (FLIP, docs/motion.md).
  const listRef = useRef<HTMLDivElement>(null);
  const lastRows = useRef(new Map<string, { top: number; group: string }>());
  const rowOrder = rows.map((r) => `${r.id}:${groupOf(r)}`).join("|");
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const base = el.getBoundingClientRect().top;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const groups = new Map(rows.map((r) => [r.id, groupOf(r)]));
    const next = new Map<string, { top: number; group: string }>();
    el.querySelectorAll<HTMLElement>("tr[data-row-id]").forEach((tr) => {
      const id = tr.dataset.rowId!;
      const top = tr.getBoundingClientRect().top - base;
      const group = groups.get(id) ?? "";
      next.set(id, { top, group });
      const was = lastRows.current.get(id);
      if (reduce || !was || Math.abs(was.top - top) < 2) return;
      // Подсветка — только у строки, сменившей группу (пришли, закрыли); при сортировке — просто доезжает.
      const moved = was.group !== group;
      tr.animate(
        moved
          ? [{ transform: `translateY(${was.top - top}px)`, backgroundColor: "hsl(var(--brand) / 0.1)" }, { transform: "none", backgroundColor: "transparent" }]
          : [{ transform: `translateY(${was.top - top}px)` }, { transform: "none" }],
        { duration: moved ? 620 : 420, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
      );
    });
    lastRows.current = next;
    // Строки читаем по порядку и группам (`rowOrder`), сам массив — каждый рендер новый.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowOrder]);

  const loadingPeriod = period !== null && !periodState.ready;
  const emptyText = period
    ? loadingPeriod && !periodState.failed ? "Загружаем резервы за период…" : "За этот период резервов нет"
    : isToday ? "На сегодня резервов нет" : "На этот день резервов нет";
  // Всё скрыто фильтром — подсказка, как их показать.
  const empty = hiddenCount > 0 ? (
    <span className="flex flex-col items-center gap-2">
      <span>{period ? "В этом периоде нет ждущих и сидящих резервов" : "В этом дне нет ждущих и сидящих резервов"}</span>
      <Button variant="outline" size="sm" onClick={() => setShowDone(true)}>
        Показать завершённые и отменённые ({hiddenCount})
      </Button>
    </span>
  ) : emptyText;

  return (
    <ListActionsContext.Provider value={actions}>
      {period && periodState.failed && (
        <div
          role="status"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm"
        >
          <span>{periodState.failed}</span>
          <Button variant="outline" size="sm" onClick={periodState.retry}>
            Повторить
          </Button>
        </div>
      )}
      <div
        ref={listRef}
        aria-busy={loadingPeriod || undefined}
        className={cn("transition-opacity duration-150", loadingPeriod && rows.length > 0 && "opacity-60")}
      >
      <DataTable
        table={table}
        label={period ? "Резервы за период" : "Резервы дня"}
        labels={LABELS}
        onColumnSizingChange={st.setColumnSizing}
        sorting={sorting}
        onSortingChange={setSorting}
        sortable={SORTABLE}
        controlColumns={["actions"]}
        // Широкие столбцы и узкое окно — «⋯» остаётся у правого края.
        stickyControls
        onRowContextMenu={canAct && wide ? (row, e) => pointer.open(e, menuFor(row.original)) : undefined}
        // И на телефоне: карточка брони там только для просмотра.
        onRowClick={(row) => selectReservation(row.original.id, undefined, row.original.listDate)}
        rowClassName={(row) => (period ? row.original.state === "finished" || row.original.state === "cancelled" || row.original.state === "no_show" : listGroup(row.original) === "closed") ? "text-muted-foreground" : undefined}
        empty={empty}
        groups={{
          key: (r) => groupOf(r),
          header: (groupRows, key) => (
            <span className="font-medium">
              {period
                ? dateGroupTitle(key, today)
                : (isPast ? PAST_LIST_GROUP_TITLE : LIST_GROUP_TITLE)[key as ListGroup]}
              <span className="ml-2 font-normal text-muted-foreground">{groupRows.length}</span>
            </span>
          ),
        }}
        mobile={{ label: period ? "Резервы за период" : "Резервы дня", nameColumn: "guest", statusColumn: "status" }}
      />
      </div>
      <LateArrivalDialog ask={lateAsk} />
      {cashierDialog}
      {pointer.element}
    </ListActionsContext.Provider>
  );
}

const collator = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });

/**
 * Сортировка по заголовкам — внутри своей группы: группы («Сейчас в зале» / «Ожидаем» /
 * «Завершены и отмены» или даты периода) остаются в своём порядке.
 */
function sortWithinGroups<R extends HallDayReservation>(
  rows: R[],
  sorting: SortingState,
  tablesOf: (r: HallDayReservation) => HallTable[],
  groupOf: (r: R) => string,
  statusOf: (r: R) => string,
): R[] {
  if (sorting.length === 0) return rows;
  const key = (r: R, id: string): string | number => {
    switch (id) {
      case "time": return r.startMin;
      case "guest": return r.guest?.name ?? "";
      case "party": return r.partySize;
      case "tables": return tablesOf(r).map((t) => t.code).join(", ");
      case "status": return statusOf(r);
      case "channel": return isCashRow(r) ? "Касса" : CHANNEL[r.channel]?.label ?? "";
      default: return 0;
    }
  };
  const compare = (a: R, b: R) => {
    for (const s of sorting) {
      const x = key(a, s.id);
      const y = key(b, s.id);
      const d = typeof x === "number" && typeof y === "number" ? x - y : collator.compare(String(x), String(y));
      if (d !== 0) return s.desc ? -d : d;
    }
    return 0;
  };
  const order = new Map<string, number>();
  for (const r of rows) if (!order.has(groupOf(r))) order.set(groupOf(r), order.size);
  return [...rows].sort((a, b) => (order.get(groupOf(a))! - order.get(groupOf(b))!) || compare(a, b));
}
