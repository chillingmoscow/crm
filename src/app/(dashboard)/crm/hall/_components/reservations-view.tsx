"use client";

import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react";
import { getCoreRowModel, useReactTable, type ColumnDef, type RowSelectionState } from "@tanstack/react-table";
import { Check, Footprints, Instagram, MessageCircle, Phone, Send } from "lucide-react";
import { DataTable, useTableState } from "@/components/shared/table";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { countRu } from "@/lib/format/plural";
import { formatPhoneDisplay } from "@/lib/format/phone";
import { formatTimer } from "@/lib/hall/card";
import type { HallDayReservation } from "@/lib/hall/map";
import { LIST_GROUP_TITLE, listGroup, PAST_LIST_GROUP_TITLE, reservationBadge, reservationRows, type ListGroup } from "@/lib/hall/reservations";
import { formatClock } from "@/lib/hall/time";
import type { Channel, HallTable } from "@/lib/hall/types";
import { cn } from "@/lib/utils";
import { useHall } from "./hall-context";
import { LateArrivalDialog } from "./late-arrival-dialog";
import { GuestAvatar, GuestMarks, NO_GUEST } from "./table-card";
import { useReservationActions, useWideScreen } from "./use-reservation-actions";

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

const ACTIONS_SIZE = 120;

/** Откуда бронь: подпись и значок (список, «Новая бронь»). */
export const CHANNEL: Record<Channel, { label: string; icon: ReactNode }> = {
  call: { label: "Звонок", icon: <Phone /> },
  telegram: { label: "Telegram", icon: <Send /> },
  whatsapp: { label: "WhatsApp", icon: <MessageCircle /> },
  instagram: { label: "Instagram", icon: <Instagram /> },
  walk_in: { label: "Без резерва", icon: <Footprints /> },
};

const visitsText = (n: number) => countRu(n, "визит", "визита", "визитов");

type ListActions = {
  /** Ширина экрана позволяет действия (≥ 768px, после гидратации). */
  wide: boolean;
  canAct: boolean;
  /** Брони, у которых сейчас идёт «Пришли». */
  arriving: ReadonlySet<string>;
  arrive: (r: HallDayReservation, tables: HallTable[]) => Promise<boolean>;
  tablesOf: (r: HallDayReservation) => HallTable[];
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

function TimeCell({ r }: { r: HallDayReservation }) {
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
      onClick={() => selectReservation(r.id)}
    >
      {time}
    </button>
  ) : (
    <span className="block">{time}</span>
  );
}

function TablesCell({ r }: { r: HallDayReservation }) {
  const ts = useListActions().tablesOf(r);
  if (ts.length === 0) return <>—</>;
  const names = ts.map((t) => t.name).join(", ");
  return (
    <span className="block min-w-0">
      <span className="block truncate font-medium tabular-nums">{ts.map((t) => t.code).join(", ")}</span>
      <span className="block truncate text-xs text-muted-foreground" data-tip={names}>{names}</span>
    </span>
  );
}

/** Статус и таймер сидящих — от часов экрана (`useHall`), обновляется раз в минуту. */
function StatusCell({ r }: { r: HallDayReservation }) {
  const { day, nowMin, isToday, isPast } = useHall();
  const badge = reservationBadge(r, day.reservations, nowMin, isToday, isPast);
  const seatedNow = r.state === "seated" && isToday;
  const over = seatedNow && nowMin > r.startMin + r.durationMin;
  const elapsed = formatTimer(nowMin - (r.arrivedMin ?? r.startMin));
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

function ArriveCell({ r }: { r: HallDayReservation }) {
  const { isToday } = useHall();
  const { canAct, wide, arriving, arrive, tablesOf } = useListActions();
  if (!canAct || !isToday || r.state !== "booked") return null;
  // Кнопка рисуется по праву, на телефоне её прячет CSS; нажатие — только на широком экране.
  return (
    <span className="flex justify-end max-md:hidden">
      <Button
        size="sm"
        variant="outline"
        className="h-8"
        status={arriving.has(r.id) ? "pending" : undefined}
        onClick={(e) => {
          e.stopPropagation();
          if (wide) void arrive(r, tablesOf(r));
        }}
      >
        <Check />
        Пришли
      </Button>
    </span>
  );
}

const COLUMN_DEFS: ColumnDef<HallDayReservation>[] = [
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
        ? [g.phone && formatPhoneDisplay(g.phone), g.stats.visits ? visitsText(g.stats.visits) : "новый гость"].filter(Boolean).join(" · ")
        : "—";
      // «Часто опаздывает» — первым во второй строке (как «обычно опаздывает» на карточке
      // стола): в узкой колонке бейдж рядом с именем съедал само имя.
      const avgLate = Math.round(g?.stats.avgLate ?? 0);
      return (
        <span className="flex min-w-0 items-center gap-3">
          <GuestAvatar guest={g} />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <span
                className={cn("truncate font-medium", r.state === "cancelled" && "text-muted-foreground line-through")}
                data-tip={g?.name}
              >
                {g?.name ?? NO_GUEST}
              </span>
              {g && <GuestMarks guest={g} />}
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
    cell: ({ row }) => row.original.partySize,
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
      const c = CHANNEL[row.original.channel] ?? CHANNEL.call;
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
    size: ACTIONS_SIZE,
    minSize: ACTIONS_SIZE,
    maxSize: ACTIONS_SIZE,
    enableResizing: false,
    cell: ({ row }) => <ArriveCell r={row.original} />,
  },
];

/**
 * Вид «Резервы»: брони дня выбранного зала таблицей, группами «Сейчас в
 * зале» / «Ожидаем» / «Завершены и отмены». Клик по строке выбирает бронь
 * (`selectReservation`); у ждущих сегодня — «Пришли» (как на карточке стола).
 * На телефоне — карточки, только просмотр.
 */
export function ReservationsView() {
  const hall = useHall();
  const { scope, day, isToday, isPast, selectedReservationId, selectReservation } = hall;
  const canAct = day.canManage;
  const wide = useWideScreen();
  const { arriving, arrive, lateAsk } = useReservationActions();
  const st = useTableState({ tableId: "hall-reservations.v1", columns: COLUMNS });

  const tableById = useMemo(() => new Map(day.tables.map((t) => [t.id, t])), [day.tables]);
  const tablesOf = useCallback(
    (r: HallDayReservation) => r.tableIds.map((id) => tableById.get(id)).filter((t): t is HallTable => t !== undefined),
    [tableById],
  );
  const rows = useMemo(() => reservationRows(scope.reservations), [scope.reservations]);
  const actions = useMemo<ListActions>(
    () => ({ wide, canAct, arriving, arrive, tablesOf }),
    [wide, canAct, arriving, arrive, tablesOf],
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

  return (
    <ListActionsContext.Provider value={actions}>
      <DataTable
        table={table}
        label="Резервы дня"
        labels={LABELS}
        onColumnSizingChange={st.setColumnSizing}
        numeric={["party"]}
        controlColumns={["actions"]}
        // И на телефоне: карточка брони там только для просмотра.
        onRowClick={(row) => selectReservation(row.original.id)}
        rowClassName={(row) => (listGroup(row.original) === "closed" ? "text-muted-foreground" : undefined)}
        empty={isToday ? "На сегодня резервов нет" : "На этот день резервов нет"}
        groups={{
          key: (r) => listGroup(r),
          header: (groupRows, key) => (
            <span className="font-medium">
              {(isPast ? PAST_LIST_GROUP_TITLE : LIST_GROUP_TITLE)[key as ListGroup]}
              <span className="ml-2 font-normal text-muted-foreground">{groupRows.length}</span>
            </span>
          ),
        }}
        mobile={{ label: "Резервы дня", nameColumn: "guest", statusColumn: "status" }}
      />
      <LateArrivalDialog ask={lateAsk} />
    </ListActionsContext.Provider>
  );
}
