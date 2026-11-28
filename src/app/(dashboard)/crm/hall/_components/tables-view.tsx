"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { toast } from "sonner";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { tableCard } from "@/lib/hall/card";
import type { GuestHit, HallDayReservation } from "@/lib/hall/map";
import { lateness } from "@/lib/hall/status";
import { formatClock } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { reservationCommand } from "../actions";
import { useHall } from "./hall-context";
import { SeatPopover, type SeatedResult } from "./seat-popover";
import { TableCard, firstName, guestCount } from "./table-card";

/** «Отменить» в уведомлении: база разрешает вернуть своё действие 5 минут, кнопка живёт 15 с. */
const UNDO_TOAST_MS = 15_000;
const FLASH_MS = 1400;
const CYRILLIC = /[а-яё]/i;

const WIDE_QUERY = "(min-width: 768px)";
const subscribeWide = (onChange: () => void) => {
  const mql = window.matchMedia(WIDE_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
};

/**
 * Широкий экран (≥ 768px), где на карточках есть действия. До гидратации и на
 * сервере — false: тап на телефоне до запуска эффектов не откроет посадку.
 */
function useWideScreen(): boolean {
  return useSyncExternalStore(subscribeWide, () => window.matchMedia(WIDE_QUERY).matches, () => false);
}

const errorText = (e: unknown, fallback: string) => {
  const message = e instanceof Error ? e.message : "";
  return CYRILLIC.test(message) ? message : fallback;
};

/**
 * Вид «Столы»: карточки столов выбранного зала, при «все залы» — с
 * заголовками залов. Клик по свободному столу — «Посадить за стол N»; у
 * ждущих гостей — «Пришли». После действия — уведомление с «Отменить».
 * На телефоне — только просмотр.
 */
export function TablesView() {
  const hall = useHall();
  // Кнопки рисуются по праву (на телефоне их прячет CSS — разметка сервера не прыгает),
  // а нажатия и окно посадки работают только на широком экране после гидратации.
  const canAct = hall.day.canManage;
  const wide = useWideScreen();
  const interactive = canAct && wide;
  const [seatId, setSeatId] = useState<string | null>(null);
  const [arriving, setArriving] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);
  // Ключ запроса на действие с бронью (действие + бронь + ревизия): повтор после сетевой
  // ошибки уходит с тем же ключом, и база вернёт прежний результат, а не «бронь изменилась».
  const requests = useRef(new Map<string, string>());
  const requestFor = useCallback((key: string) => {
    let request = requests.current.get(key);
    if (!request) {
      request = crypto.randomUUID();
      requests.current.set(key, request);
    }
    return request;
  }, []);
  useEffect(() => () => window.clearTimeout(flashTimer.current), []);

  const { scope, day, nowMin, isToday, finder, fits } = hall;
  const fitRange = `${formatClock(finder.startMin)}–${formatClock(finder.startMin + finder.durationMin)}`;

  const groups = useMemo(() => {
    if (hall.hallId || day.halls.length < 2) return [{ id: "all", name: null as string | null, tables: scope.tables }];
    const known = new Set(day.halls.map((h) => h.id));
    return [
      ...day.halls.map((h) => ({ id: h.id, name: h.name as string | null, tables: scope.tables.filter((t) => t.hallId === h.id) })),
      { id: "other", name: null, tables: scope.tables.filter((t) => !known.has(t.hallId)) },
    ].filter((g) => g.tables.length > 0);
  }, [hall.hallId, day.halls, scope.tables]);

  const highlight = useCallback((tableId: string) => {
    window.clearTimeout(flashTimer.current);
    setFlash(tableId);
    flashTimer.current = window.setTimeout(() => setFlash(null), FLASH_MS);
  }, []);

  const undo = useCallback(async (result: SeatedResult, tableId: string) => {
    const key = `revert:${result.id}:${result.revision}`;
    try {
      await hall.apply(await reservationCommand("revert", {
        id: result.id, revision: result.revision, request: requestFor(key), input: {},
      }));
      requests.current.delete(key);
      highlight(tableId);
      toast.success("Посадка отменена");
    } catch (e) {
      toast.error(errorText(e, "Не удалось отменить посадку"));
    }
  }, [hall, highlight, requestFor]);

  const book = useCallback((t: HallTable) => {
    setSeatId(null);
    hall.openBooking({ tableIds: [t.id], startMin: hall.finderOpen ? finder.startMin : undefined });
  }, [hall, finder.startMin]);

  const seated = useCallback((t: HallTable, result: SeatedResult, party: number, guest: GuestHit | null) => {
    setSeatId(null);
    highlight(t.id);
    const who = guest ? `${firstName(guest)}, ${guestCount(party)}` : guestCount(party);
    toast.success(`Стол ${t.code} занят · ${who}`, {
      duration: UNDO_TOAST_MS,
      action: { label: "Отменить", onClick: () => void undo(result, t.id) },
    });
  }, [highlight, undo]);

  const arrive = useCallback(async (t: HallTable, r: HallDayReservation) => {
    if (arriving) return;
    setArriving(r.id);
    const late = lateness(r.startMin, nowMin, r.channel);
    const key = `seat:${r.id}:${r.revision}`;
    try {
      const result = await hall.apply(await reservationCommand("seat", {
        id: r.id, revision: r.revision, request: requestFor(key), input: {},
      }));
      requests.current.delete(key);
      highlight(t.id);
      toast.success(
        `${firstName(r.guest)} за столом ${t.code}${late > 0 ? ` · опоздание ${late} мин записано в историю` : ""}`,
        { duration: UNDO_TOAST_MS, action: { label: "Отменить", onClick: () => void undo(result, t.id) } },
      );
    } catch (e) {
      toast.error(errorText(e, "Не удалось отметить приход"));
    } finally {
      setArriving(null);
    }
  }, [arriving, hall, nowMin, highlight, undo, requestFor]);

  return (
    <div className="space-y-8">
      {groups.map((g) => (
        <section key={g.id} aria-label={g.name ?? undefined}>
          {g.name && <h3 className="mb-3 text-base font-semibold">{g.name}</h3>}
          <div key={hall.hallId ?? "all"} className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
            {g.tables.map((t, i) => {
              const model = tableCard(t, day.reservations, nowMin, isToday);
              const card = (
                <TableCard
                  table={t}
                  model={model}
                  fit={fits?.get(t.id)}
                  fitRange={fitRange}
                  canAct={canAct}
                  interactive={interactive}
                  isToday={isToday}
                  flash={flash === t.id}
                  selected={interactive && isToday && seatId === t.id}
                  arriving={model.main !== null && arriving === model.main.id}
                  onSeat={() => setSeatId(t.id)}
                  onBook={() => book(t)}
                  onArrive={(r) => void arrive(t, r)}
                />
              );
              // Окно посадки открывается у свободного стола сегодня (`onSeat` есть только у него).
              // Если пока оно открыто стол заняли или забронировали рядом — окно остаётся и
              // предупреждает, а отказ базы показывает на месте. Обёртка одна для всех карточек:
              // при смене статуса карточка не пересоздаётся.
              return (
                <SeatAnchor
                  key={t.id}
                  table={t}
                  open={interactive && isToday && seatId === t.id}
                  onOpenChange={(open) => setSeatId(open ? t.id : null)}
                  style={{ animationDelay: `${Math.min(i, 12) * 30}ms` }}
                  defaultParty={hall.finderOpen ? finder.partySize : Math.min(2, t.maxGuests)}
                  onBook={() => book(t)}
                  onSeated={(result, party, guest) => seated(t, result, party, guest)}
                >
                  {card}
                </SeatAnchor>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

/** Карточка — точка привязки окна «Посадить за стол N». */
function SeatAnchor({
  table,
  open,
  onOpenChange,
  style,
  defaultParty,
  onBook,
  onSeated,
  children,
}: {
  table: HallTable;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  style: CSSProperties;
  defaultParty: number;
  onBook: () => void;
  onSeated: (result: SeatedResult, party: number, guest: GuestHit | null) => void;
  children: ReactNode;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  // Куда вернуть фокус: кнопка карточки, которой открыли окно (или сама карточка).
  const opener = useRef<HTMLElement | null>(null);
  // Закрыли мышью — фокус не возвращаем (как в общих поповерах); с клавиатуры — возвращаем.
  const viaPointer = useRef(false);
  useLayoutEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && anchor.current?.contains(active) ? active : null;
    viaPointer.current = false;
  }, [open]);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor ref={anchor} className="table-row-in h-full" style={style}>
        {children}
      </PopoverAnchor>
      <PopoverContent
        side="bottom"
        align="center"
        sideOffset={8}
        collisionPadding={12}
        className="w-[340px] max-w-[calc(100vw-24px)] p-0"
        // Клик по самой карточке не закрывает окно (иначе оно мигнёт: закрылось и открылось).
        onInteractOutside={(e) => {
          if (anchor.current?.contains(e.target as Node)) e.preventDefault();
        }}
        onPointerDown={() => { viaPointer.current = true; }}
        onPointerDownOutside={() => { viaPointer.current = true; }}
        onKeyDown={() => { viaPointer.current = false; }}
        onCloseAutoFocus={(e) => {
          // Триггера у окна нет (оно привязано к карточке) — фокус возвращаем сами.
          e.preventDefault();
          if (viaPointer.current) return;
          const target = opener.current?.isConnected ? opener.current : anchor.current?.querySelector<HTMLElement>('[role="group"]');
          target?.focus();
        }}
      >
        <SeatPopover
          table={table}
          defaultParty={defaultParty}
          onBook={onBook}
          onClose={() => onOpenChange(false)}
          onSeated={onSeated}
        />
      </PopoverContent>
    </Popover>
  );
}
