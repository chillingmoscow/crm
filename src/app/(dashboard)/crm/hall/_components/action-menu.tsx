"use client";

import { Fragment, useCallback, useState, type MouseEvent, type ReactNode } from "react";
import { Armchair, Ban, CalendarPlus, Check, Clock, DoorOpen, Eye, MoveRight, Pencil, Trash2, UserX } from "lucide-react";
import type { TableRowMenuAction } from "@/components/shared/table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
export function useReservationMenu({ arrive, finish }: {
  arrive: (r: HallDayReservation, tables: HallTable[]) => Promise<boolean>;
  finish: (r: HallDayReservation, tables: HallTable[]) => Promise<boolean>;
}) {
  const { day, isToday, isPast, nowMin, selectReservation, canDelete, removeReservation } = useHall();
  return useCallback((r: HallDayReservation, tables: HallTable[]): TableRowMenuAction[] => {
    const open = (intent?: ReservationIntent) => () => selectReservation(r.id, intent);
    const items: TableRowMenuAction[] = [{ label: "Открыть", icon: <Eye />, onSelect: open() }];
    const canManage = day.canManage && !isPast;
    if (r.state === "booked") {
      if (canManage && isToday) items.push({ label: "Пришли", icon: <Check />, onSelect: () => void arrive(r, tables) });
      if (canManage) items.push({ label: "Изменить", icon: <Pencil />, onSelect: open("edit") });
      const canNoShow = isPast ? day.canCancel : canManage && isToday && nowMin >= r.startMin;
      if (canNoShow) items.push({ label: "Не пришли", icon: <UserX />, onSelect: open("no_show"), separatorBefore: true });
      if (isPast ? day.canCancel : canManage) {
        items.push({ label: "Отменить резерв", icon: <Ban />, destructive: true, onSelect: open("cancel"), separatorBefore: !canNoShow });
      }
    } else if (r.state === "seated" && canManage) {
      items.push(
        { label: "Пересадить", icon: <MoveRight />, onSelect: open("move") },
        { label: "Продлить", icon: <Clock />, onSelect: open("extend") },
        { label: "Закрыть стол", icon: <DoorOpen />, onSelect: () => void finish(r, tables), separatorBefore: true },
      );
    }
    // Удалить совсем (право удалять резервы, по умолчанию — владелец): в любом состоянии.
    if (canDelete) {
      items.push({ label: "Удалить резерв", icon: <Trash2 />, destructive: true, separatorBefore: true, onSelect: () => removeReservation(r, tables) });
    }
    return items;
  }, [day.canManage, day.canCancel, isToday, isPast, nowMin, selectReservation, arrive, finish, canDelete, removeReservation]);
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
