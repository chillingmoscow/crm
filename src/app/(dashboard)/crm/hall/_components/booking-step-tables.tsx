"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Check, ChevronRight, Crown, Gamepad2 } from "lucide-react";
import { ExpandPanel } from "@/components/shared/overview-toggle";
import { Button } from "@/components/ui/button";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatRub } from "@/components/shared/money";
import { countRu } from "@/lib/format/plural";
import { groupByHall, type FitRow, type TablePair, type TableRanking, type UnfitRow } from "@/lib/hall/booking";
import { seatsText, type FriendInHall } from "@/lib/hall/friends";
import { PersonAvatar } from "@/components/people/person-avatar";
import { capacityText } from "@/lib/hall/capacity";
import type { HallDayReservation } from "@/lib/hall/map";
import { formatClock } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { cn } from "@/lib/utils";
import { firstName } from "./table-card";

/**
 * Шаг «Стол»: свободные на весь промежуток столы (любимые гостя и «по размеру» —
 * сверху внутри своего зала, порядок залов не меняется), у каждого — «дальше бронь в …» или «свободен до закрытия»; можно
 * отметить несколько. Если один стол гостей не вмещает — пары соседних.
 * Неподходящие — свёрнуты под «Не подходят · N» с причиной. Строки разложены
 * по залам. Для мероприятия (несколько столов) можно отметить и «Не подходят»,
 * кроме занятых: вместимость тогда — по сумме (`selectionProblem`).
 */
export function BookingStepTables({
  ranking,
  reservations,
  halls,
  selected,
  onToggle,
  onPickPair,
  summary,
  loadError,
  onRetry,
  error,
  prefillMiss,
  emptyText = "На это время свободных столов нет. Вернитесь и сдвиньте время или уменьшите продолжительность.",
  friends = [],
}: {
  /** null — день ещё грузится. */
  ranking: TableRanking | null;
  reservations: HallDayReservation[];
  /** Залы заведения по порядку: строки столов — подгруппами по залам. */
  halls: readonly { id: string; name: string; sortOrder: number }[];
  selected: readonly string[];
  onToggle: (tableId: string) => void;
  onPickPair: (pair: TablePair) => void;
  /** «сегодня, 20:00–23:00 · 4 гостя». */
  summary: string;
  loadError: string | null;
  onRetry: () => void;
  /** Ошибка создания брони (стол заняли из другой вкладки и т. п.). */
  error: string | null;
  /** Стол с карточки или таймлайна не подходит: он не выбран, здесь — почему. */
  prefillMiss?: { table: HallTable; row: UnfitRow | null } | null;
  /** Свободных столов нет совсем (пересадка — свой текст). */
  emptyText?: string;
  /** Знакомые гостя за столами сейчас (резерв на сегодня, гость из базы): группой сверху. */
  friends?: FriendInHall[];
}) {
  // Столы, где сидят знакомые гостя: метка «здесь Анна» и такие столы — наверх списка.
  const friendAt = new Map<string, FriendInHall>();
  for (const f of friends) for (const id of f.tableIds) if (!friendAt.has(id)) friendAt.set(id, f);
  const first = <T extends { table: HallTable }>(rows: readonly T[]) =>
    [...rows].sort((a, b) => Number(friendAt.has(b.table.id)) - Number(friendAt.has(a.table.id)));
  const fitRows = ranking ? first(ranking.fit) : [];
  const unfitRows = ranking ? first(ranking.unfit) : [];
  // Стол знакомого обычно занят им же — тогда «Не подходят» раскрыты сразу, чтобы метку было видно.
  const friendUnfit = unfitRows.some((r) => friendAt.has(r.table.id));
  const [showUnfit, setShowUnfit] = useState(friendUnfit);
  // Список столов мог прийти позже (день грузится): раскрыть один раз, когда метка появилась.
  const opened = useRef(friendUnfit);
  useEffect(() => {
    if (friendUnfit && !opened.current) {
      opened.current = true;
      setShowUnfit(true);
    }
  }, [friendUnfit]);

  return (
    <>
      {error && (
        <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-[13px] text-destructive">
          {error}
        </p>
      )}
      {prefillMiss && (
        <Warning>
          Стол {prefillMiss.table.code} не подходит:{" "}
          {prefillMiss.row ? unfitText(prefillMiss.row, reservations) : "не используется в этот день"}
        </Warning>
      )}
      <DrawerSection
        title="Свободные столы"
        actions={<span className="text-[13px] tabular-nums text-muted-foreground">{summary}</span>}
      >
        {loadError ? (
          <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
            <span>{loadError}</span>
            <Button variant="outline" size="sm" onClick={onRetry}>
              Повторить
            </Button>
          </div>
        ) : !ranking ? (
          <div className="space-y-2" aria-busy>
            {[0, 1, 2].map((i) => <Skeleton key={i} className="h-[62px] w-full rounded-[10px]" />)}
          </div>
        ) : ranking.fit.length > 0 ? (
          <ByHall rows={fitRows} halls={halls}>
            {(row) => (
              <FitTableRow key={row.table.id} row={row} reservations={reservations} friend={friendAt.get(row.table.id)} on={selected.includes(row.table.id)} onClick={() => onToggle(row.table.id)} />
            )}
          </ByHall>
        ) : ranking.pairs.length === 0 ? (
          <Warning>{emptyText}</Warning>
        ) : (
          <Warning>Ни один свободный стол не вмещает всех гостей: можно занять два соседних.</Warning>
        )}
      </DrawerSection>

      {ranking && ranking.pairs.length > 0 && (
        <DrawerSection title="Два стола рядом">
          <div className="flex flex-col gap-2">
            {ranking.pairs.map((pair) => {
              const on = pair.tables.every((t) => selected.includes(t.id)) && selected.length === 2;
              return <PairRow key={pair.tables.map((t) => t.id).join("+")} pair={pair} on={on} onClick={() => onPickPair(pair)} />;
            })}
          </div>
        </DrawerSection>
      )}

      {ranking && ranking.unfit.length > 0 && (
        <section className="mt-4 space-y-2">
          <Button
            variant="ghost"
            size="sm"
            className="-ml-3 text-muted-foreground"
            aria-expanded={showUnfit}
            onClick={() => setShowUnfit((v) => !v)}
          >
            <ChevronRight className={cn("motion-chevron", showUnfit && "rotate-90")} />
            Не подходят · {ranking.unfit.length}
          </Button>
          <ExpandPanel open={showUnfit}>
            <div className="pt-1">
              <ByHall rows={unfitRows} halls={halls}>
                {(row) => (
                  <UnfitTableRow
                    key={row.table.id}
                    row={row}
                    friend={friendAt.get(row.table.id)}
                    reservations={reservations}
                    on={selected.includes(row.table.id)}
                    onClick={() => onToggle(row.table.id)}
                  />
                )}
              </ByHall>
            </div>
          </ExpandPanel>
        </section>
      )}
    </>
  );
}

/** Строки столов подгруппами по залам; подпись зала — когда залов в заведении больше одного. */
function ByHall<T extends { table: HallTable }>({
  rows, halls, children,
}: {
  rows: readonly T[];
  halls: readonly { id: string; name: string; sortOrder: number }[];
  children: (row: T) => ReactNode;
}) {
  const groups = groupByHall(rows, halls);
  const titled = halls.length > 1;
  return (
    <div className="flex flex-col gap-4">
      {groups.map((g) => (
        <div key={g.hall.id} role={titled ? "group" : undefined} aria-label={titled ? g.hall.name : undefined} className="flex flex-col gap-2">
          {/* Подпись группы внутри раздела — как подпись поля (DS «Боковая панель»): мельче заголовка раздела. */}
          {titled && <h4 className="text-sm font-medium">{g.hall.name}</h4>}
          {g.rows.map(children)}
        </div>
      ))}
    </div>
  );
}

/**
 * Над кнопкой резерва: у нескольких столов — «Мероприятие» и «3 стола · 12 мест»,
 * и почему выбор не годится (`selectionProblem`). Область всегда в разметке и
 * объявляется скринридером (`aria-live`): текст появляется в уже существующей
 * области. `id` — для `aria-describedby` недоступной кнопки.
 */
export function SelectionSummary({ id, tables, problem, event }: {
  id: string;
  tables: readonly HallTable[];
  problem: string | null;
  /** Резерв (не посадка без резерва): на нескольких столах это мероприятие. */
  event: boolean;
}) {
  const many = tables.length > 1;
  const seats = tables.reduce((sum, t) => sum + t.maxGuests, 0);
  return (
    <FooterNote id={id}>
      {many && event && <StatusBadge tone="neutral">Мероприятие</StatusBadge>}
      {many && (
        <span className="tabular-nums text-muted-foreground">
          {countRu(tables.length, "стол", "стола", "столов")} · {countRu(seats, "место", "места", "мест")}
        </span>
      )}
      {problem && (
        <span className={cn(tables.length ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>{problem}</span>
      )}
    </FooterNote>
  );
}

/**
 * Строка подвала над кнопками — почему кнопка недоступна и что выбрано. Пустая
 * строка места не занимает, но остаётся в разметке живой областью.
 */
export function FooterNote({ id, children }: { id: string; children?: ReactNode }) {
  return (
    <div id={id} aria-live="polite" className="mb-3 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px] empty:mb-0">
      {children}
    </div>
  );
}

/** Подвал шага: строка `FooterNote` над кнопками. */
export function TablesFooter({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  return (
    <div className="flex w-full min-w-0 flex-col">
      {summary}
      <div className="flex items-center justify-end gap-2">{children}</div>
    </div>
  );
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm [&_svg]:mt-0.5 [&_svg]:size-4 [&_svg]:shrink-0">
      <AlertTriangle />
      <div>{children}</div>
    </div>
  );
}

const guestsUpTo = (n: number) => `до ${countRu(n, "гостя", "гостей", "гостей")}`;
/** «гостей 3 · до 4» — комфортно и максимум. */
const guestsOf = (t: HallTable) => `гостей ${capacityText(t)}`;

function TableFeatures({ table }: { table: HallTable }) {
  return (
    <>
      {table.console && (
        <span role="img" aria-label={`PlayStation ${table.console.slice(2)}`} data-tip={table.console.toUpperCase()} className="inline-flex text-muted-foreground [&_svg]:size-4">
          <Gamepad2 />
        </span>
      )}
      {table.isVip && (
        <span role="img" aria-label="VIP" data-tip="VIP" className="inline-flex text-amber-600 dark:text-amber-400 [&_svg]:size-4">
          <Crown />
        </span>
      )}
    </>
  );
}

const vipPrice = (t: HallTable) => (t.isVip && t.vipHourPrice ? ` · ${formatRub(t.vipHourPrice)}/ч` : "");

export function RowShell({
  on,
  disabled,
  onClick,
  code,
  title,
  sub,
  aside,
}: {
  on: boolean;
  disabled?: boolean;
  onClick?: () => void;
  code: ReactNode;
  title: ReactNode;
  sub: ReactNode;
  aside?: ReactNode;
}) {
  const body = (
    <>
      <span
        className={cn(
          "flex h-9 min-w-9 shrink-0 items-center justify-center rounded-lg bg-muted px-1.5 text-sm font-bold tabular-nums transition-colors duration-200",
          on && "bg-brand/10 text-brand",
        )}
      >
        {code}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5 font-semibold">{title}</span>
        <span className="block break-words text-xs text-muted-foreground">{sub}</span>
      </span>
      {aside}
      {!disabled && (
        <span
          aria-hidden
          className={cn(
            "flex size-[18px] shrink-0 items-center justify-center rounded-[5px] border-[1.5px] border-input transition-colors duration-200",
            on && "border-brand bg-brand text-white",
          )}
        >
          {on && <Check className="size-3" strokeWidth={3} />}
        </span>
      )}
    </>
  );
  const cls = cn(
    "flex w-full items-center gap-3 rounded-[10px] border px-3.5 py-3 text-left transition-[border-color,box-shadow,background-color] duration-200",
    disabled ? "bg-muted/40 opacity-70" : "hover:border-foreground/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    on && "border-brand shadow-[0_0_0_3px] shadow-brand/15 hover:border-brand",
  );
  if (disabled) return <div className={cls}>{body}</div>;
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cls}>
      {body}
    </button>
  );
}

/** Метка на строке стола: здесь сидит знакомый гостя — аватар и «здесь Анна · 2 места». */
function FriendMark({ friend }: { friend: FriendInHall }) {
  return (
    <span
      className="inline-flex h-6 max-w-[160px] shrink-0 items-center gap-1 rounded-full bg-brand/10 pl-0.5 pr-2 text-xs text-brand"
      data-tip={`За столом знакомый гостя: ${friend.name}, свободно ${seatsText(friend.free)}`}
    >
      <PersonAvatar name={friend.name} src={friend.photoUrl} size="sm" interactive={false} />
      <span className="truncate">здесь {friend.name.split(/\s+/)[0]}</span>
    </span>
  );
}

/** Каким по счёту любимым столом гостя идёт этот. */
function FavouriteMark({ rank }: { rank: number }) {
  return <StatusBadge tone="info">любимый №{rank}</StatusBadge>;
}

/** Чем занят стол, за который всё равно можно подсадить. */
function sharedRowText(busy: NonNullable<FitRow["shared"]>, reservations: HallDayReservation[]): string {
  const r = reservations.find((x) => x.id === busy.reservationId);
  if (r?.state === "booked") return `резерв в ${formatClock(r.startMin)}`;
  return r?.guest ? `уже сидят: ${firstName(r.guest)}` : "уже сидят гости";
}

function FitTableRow({ row, reservations, on, onClick, friend }: {
  row: FitRow;
  reservations: HallDayReservation[];
  on: boolean;
  onClick: () => void;
  friend?: FriendInHall;
}) {
  const t = row.table;
  return (
    <RowShell
      on={on}
      onClick={onClick}
      code={t.code}
      title={<><span className="truncate">{t.name}</span><TableFeatures table={t} /></>}
      sub={
        <>
          {guestsOf(t)}
          {vipPrice(t)}
          {row.shared ? (
            // Пересадка сидящих за занятый стол (499): гости сядут рядом отдельной компанией.
            <span className="block text-amber-700 dark:text-amber-400">{sharedRowText(row.shared, reservations)}</span>
          ) : (
            <>
              {" · "}
              <span className={cn(row.tight && "text-amber-700 dark:text-amber-400")}>
                {row.nextStartMin !== null ? `дальше резерв в ${formatClock(row.nextStartMin)}` : "свободен до закрытия"}
              </span>
            </>
          )}
          {/* Тесно — подсказка стола: «подставить стул», «развернуть диван с Камина». */}
          {row.fit === "crowded" && t.seatingNote ? (
            <span className="block text-amber-700 dark:text-amber-400">{t.seatingNote}</span>
          ) : null}
        </>
      }
      aside={
        <span className="flex shrink-0 flex-wrap justify-end gap-1">
          {friend && <FriendMark friend={friend} />}
          {row.favouriteRank !== null && <FavouriteMark rank={row.favouriteRank} />}
          {row.fit === "sized" && <StatusBadge tone="success">по размеру</StatusBadge>}
          {row.fit === "crowded" && <StatusBadge tone="warning">тесно</StatusBadge>}
          {row.fit === "roomy" && <StatusBadge tone="neutral">большой стол</StatusBadge>}
        </span>
      }
    />
  );
}

function PairRow({ pair, on, onClick }: { pair: TablePair; on: boolean; onClick: () => void }) {
  const [a, b] = pair.tables;
  return (
    <RowShell
      on={on}
      onClick={onClick}
      code={`${a.code}+${b.code}`}
      title={<span className="truncate">{a.name} и {b.name}</span>}
      sub={`вместе ${guestsUpTo(pair.capacity)}`}
    />
  );
}

/**
 * Почему стол не подходит: «мал», «занят 19:00–22:00 · Марина», «занят с 14:36 ·
 * время вышло · Тимур» (засиделись — конца нет, как «Время вышло» на карточке),
 * «нет PlayStation», «не VIP».
 */
export function unfitText(row: UnfitRow, reservations: HallDayReservation[]): string {
  switch (row.reason) {
    case "small": return "мал";
    case "no_console": return "нет PlayStation";
    case "not_vip": return "не VIP";
    default: {
      const r = row.busy ? reservations.find((x) => x.id === row.busy?.reservationId) : undefined;
      return row.busy
        ? `${row.busy.overstay ? `занят с ${formatClock(row.busy.from)} · время вышло` : `занят ${formatClock(row.busy.from)}–${formatClock(row.busy.to)}`}${r ? ` · ${firstName(r.guest)}` : ""}`
        : "занят";
    }
  }
}

function UnfitTableRow({ row, reservations, friend, on, onClick }: {
  row: UnfitRow;
  reservations: HallDayReservation[];
  friend?: FriendInHall;
  on: boolean;
  onClick: () => void;
}) {
  const t = row.table;
  // Занятый стол не выбирается никогда; остальные — для мероприятия на несколько столов.
  const busy = row.reason === "busy";
  return (
    <RowShell
      on={!busy && on}
      disabled={busy}
      onClick={busy ? undefined : onClick}
      code={t.code}
      title={<><span className="truncate">{t.name}</span><TableFeatures table={t} /></>}
      sub={`${guestsOf(t)} · ${unfitText(row, reservations)}`}
      aside={
        friend || row.favouriteRank !== null ? (
          <span className="flex shrink-0 flex-wrap justify-end gap-1">
            {friend && <FriendMark friend={friend} />}
            {row.favouriteRank !== null && <FavouriteMark rank={row.favouriteRank} />}
          </span>
        ) : undefined
      }
    />
  );
}
