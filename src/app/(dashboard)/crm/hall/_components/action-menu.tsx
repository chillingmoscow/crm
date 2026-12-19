"use client";

import { Fragment, useCallback, useState, type MouseEvent, type ReactNode } from "react";
import { ArrowLeftRight, Armchair, Ban, CalendarPlus, Check, Clock, DoorOpen, Eye, MoveRight, Pencil, ReceiptText, Trash2, Undo2, UserX } from "lucide-react";
import type { TableRowMenuAction } from "@/components/shared/table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { shiftDayMinutes } from "@/lib/hall/booking";
import { otherGuestsChoices } from "@/lib/hall/cash-seating";
import { canUnseat } from "@/lib/hall/swap";
import type { HallDayReservation } from "@/lib/hall/map";
import type { HallTable } from "@/lib/hall/types";
import { useHall, type ReservationIntent } from "./hall-context";

/**
 * Действия с резервом — одни и те же в меню «⋯» строки «Списка» и в меню по правой
 * кнопке на карточке стола, строке списка и плашке таймлайна. «Пришли» и «Закрыть
 * стол» выполняются сразу; остальное открывает мини-карточку резерва в нужном шаге
 * (`selectReservation(id, intent)`): правка, пересадка, продление, подтверждение
 * неявки или отмены — там же, где эти действия с кнопок.
 */
export function useReservationMenu({ arrive, finish, otherGuests, notArrived }: {
  arrive: (r: HallDayReservation, tables: HallTable[]) => Promise<boolean>;
  finish: (r: HallDayReservation, tables: HallTable[]) => Promise<boolean>;
  otherGuests: (r: HallDayReservation, tables: HallTable[]) => Promise<boolean>;
  notArrived: (r: HallDayReservation, tables: HallTable[]) => Promise<boolean>;
}) {
  const { day, today, nowMin, openSplit, selectReservation, runOnDay, canDelete, removeReservation } = useHall();
  /**
   * `rowDate` — рабочая дата резерва, если он не в дне на экране (строка «Списка» за период):
   * правила действий — по его дате, а «Пришли», «Закрыть стол» и «Удалить резерв» сначала
   * переводят экран в этот день (`runOnDay`); шаги мини-карточки открываются там же.
   */
  return useCallback((r: HallDayReservation, tables: HallTable[], rowDate?: string): TableRowMenuAction[] => {
    const date = rowDate ?? day.businessDate;
    const foreign = date !== day.businessDate;
    const isToday = date === today;
    const isPast = date < today;
    // «Сейчас» — минуты рабочего дня резерва: часы экрана считаются от дня на экране.
    const now = shiftDayMinutes(nowMin, day.businessDate, date);
    const open = (intent?: ReservationIntent) => () => selectReservation(r.id, intent, date);
    const act = (fn: (r: HallDayReservation, tables: HallTable[]) => void) =>
      foreign ? () => runOnDay(date, r.id, fn) : () => fn(r, tables);
    const items: TableRowMenuAction[] = [{ label: "Открыть", icon: <Eye />, onSelect: open() }];
    const canManage = day.canManage && !isPast;
    // Гости прошлого дня, стол которых не закрыли: закрыть его можно только в том дне («Открыть»).
    if (r.carriedFrom) {
      if (canDelete) items.push({ label: "Удалить резерв", icon: <Trash2 />, destructive: true, separatorBefore: true, onSelect: act(removeReservation) });
      return items;
    }
    if (r.state === "booked") {
      if (canManage && isToday) items.push({ label: "Пришли", icon: <Check />, onSelect: act((rr, tt) => void arrive(rr, tt)) });
      if (canManage) items.push({ label: "Изменить", icon: <Pencil />, onSelect: open("edit") });
      if (canManage) items.push({ label: "Поменять столами", icon: <ArrowLeftRight />, onSelect: open("swap") });
      const canNoShow = isPast ? day.canCancel : canManage && isToday && now >= r.startMin;
      if (canNoShow) items.push({ label: "Не пришли", icon: <UserX />, onSelect: open("no_show"), separatorBefore: true });
      if (isPast ? day.canCancel : canManage) {
        items.push({ label: "Отменить резерв", icon: <Ban />, destructive: true, onSelect: open("cancel"), separatorBefore: !canNoShow });
      }
    } else if (r.state === "seated" && canManage) {
      items.push(
        { label: "Изменить", icon: <Pencil />, onSelect: open("edit") },
        { label: "Пересадить", icon: <MoveRight />, onSelect: open("move") },
        { label: "Поменять столами", icon: <ArrowLeftRight />, onSelect: open("swap") },
        { label: "Продлить", icon: <Clock />, onSelect: open("extend") },
      );
      // «Пришли» нажали по ошибке — резерв снова ждёт (сегодня; приход по кассе — «Это другие гости»).
      if (isToday && canUnseat(r)) items.push({ label: "Ещё не пришли", icon: <Undo2 />, onSelect: act((rr, tt) => void notArrived(rr, tt)) });
      items.push({ label: "Закрыть стол", icon: <DoorOpen />, onSelect: act((rr, tt) => void finish(rr, tt)), separatorBefore: true });
    }
    // «Это другие гости» (только сегодня): приход, отмеченный кассой, — резерв назад в «Ждём»;
    // у компании с несколькими чеками (или рядом с ничьим) — отделить часть чеков.
    if (day.canManage && isToday) {
      for (const choice of otherGuestsChoices(r, tables, day.openOrders, day.dayStartHour * 60)) {
        const tableId = choice.tableId;
        if (tableId !== null && foreign) continue;
        items.push({
          label: choice.label, icon: <ReceiptText />,
          onSelect: tableId === null ? act((rr, tt) => void otherGuests(rr, tt)) : () => openSplit(r.id, tableId),
        });
      }
    }
    // Удалить совсем (право удалять резервы, по умолчанию — владелец): в любом состоянии.
    if (canDelete) {
      items.push({ label: "Удалить резерв", icon: <Trash2 />, destructive: true, separatorBefore: true, onSelect: act(removeReservation) });
    }
    return items;
  }, [day.businessDate, day.canManage, day.canCancel, today, nowMin, selectReservation, runOnDay, arrive, finish, otherGuests, notArrived, canDelete, removeReservation, openSplit, day.openOrders, day.dayStartHour]);
}

/** Действия свободного стола: «Разместить» (сегодня) и «Резерв». */
export function freeTableMenu({ isToday, onSeat, onBook }: { isToday: boolean; onSeat: () => void; onBook: () => void }): TableRowMenuAction[] {
  return [
    ...(isToday ? [{ label: "Разместить", icon: <Armchair />, onSelect: onSeat }] : []),
    { label: "Резерв", icon: <CalendarPlus />, onSelect: onBook },
  ];
}

/**
 * Меню по правой кнопке мыши: открывается у курсора с переданными действиями.
 * `open(e, actions)` — из обработчика `onContextMenu`; пустой список — системное
 * меню браузера не перехватывается. `element` — вставить один раз в дерево вида.
 */
export function usePointerMenu() {
  const [menu, setMenu] = useState<{ x: number; y: number; actions: TableRowMenuAction[] } | null>(null);
  const open = useCallback((e: MouseEvent, actions: TableRowMenuAction[]) => {
    if (actions.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, actions });
  }, []);
  const element: ReactNode = menu ? (
    <DropdownMenu open onOpenChange={(o) => { if (!o) setMenu(null); }} modal={false}>
      <DropdownMenuTrigger asChild>
        <span aria-hidden className="pointer-events-none fixed size-0" style={{ left: menu.x, top: menu.y }} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="bottom" sideOffset={2} className="w-56">
        {menu.actions.map((a) => (
          <Fragment key={a.label}>
            {a.separatorBefore && <DropdownMenuSeparator />}
            <DropdownMenuItem
              disabled={a.disabled}
              className={a.destructive ? "text-destructive focus:text-destructive" : "text-foreground"}
              onSelect={a.onSelect}
            >
              {a.icon && (
                <span className="mr-2 flex size-4 items-center justify-center text-current [&_svg]:size-4 [&_svg]:text-current">{a.icon}</span>
              )}
              {a.label}
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null;
  return { open, element };
}
