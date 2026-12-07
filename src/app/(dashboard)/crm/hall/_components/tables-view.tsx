"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { Armchair, CalendarPlus, RotateCcw } from "lucide-react";
import { useConfirm } from "@/components/shared/confirm-dialog";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { tableCard, type TableCardModel } from "@/lib/hall/card";
import { isCashRow } from "@/lib/hall/cash-seating";
import type { GuestHit, HallDayReservation } from "@/lib/hall/map";
import { cashierSeatQuestion } from "@/lib/hall/open-orders";
import { hallGroups } from "@/lib/hall/overview";
import { hookahCardFor } from "@/lib/hall/hookah";
import { passPlates, showPassReminder } from "@/lib/hall/pass";
import { formatClock } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { HALL_CARD_AUTO_PX, HALL_CARD_MIN_PX } from "@/lib/hall/view-prefs";
import { freeTableMenu, usePointerMenu, useReservationMenu } from "./action-menu";
import { errorText } from "@/lib/actions/error-text";
import { setTableClosedToday } from "./hall-actions";
import { useHall } from "./hall-context";
import { LateArrivalDialog } from "./late-arrival-dialog";
import { SEAT_DRAFT_FORM, SeatPopover, type SeatDraft, type SeatedResult } from "./seat-popover";
import { peekRestoredDraft } from "@/lib/deploy/client";
import { TableCard, firstName, guestCount, type CardHookah, type CardPass } from "./table-card";
import { useHookahMark } from "./use-hookah-mark";
import { usePassMark } from "./use-pass-mark";
import { UNDO_TOAST_MS, useReservationActions, useWideScreen } from "./use-reservation-actions";
import { useTableDrag } from "./use-table-drag";

/**
 * Вид «Столы»: карточки столов выбранного зала, при «все залы» — с
 * заголовками залов. Клик по свободному столу — «Разместить за столом N»; у
 * ждущих гостей — «Пришли». Карточку сидящих или ближайшего резерва можно
 * перетащить на другой стол (`useTableDrag`). После действия — уведомление с
 * «Отменить». На телефоне — только просмотр.
 */
export function TablesView() {
  const hall = useHall();
  // Кнопки рисуются по праву (на телефоне их прячет CSS — разметка сервера не прыгает),
  // а нажатия и окно посадки работают только на широком экране после гидратации.
  // Прошедший день — только просмотр: ни «Разместить», ни «Забронировать» (как в таймлайне).
  const canAct = hall.day.canManage && !hall.isPast;
  const wide = useWideScreen();
  const interactive = canAct && wide;
  const [seatId, setSeatId] = useState<string | null>(null);
  // Окно посадки было открыто, когда страница перезагрузилась на новую версию, — открыть снова.
  const seatRestoreChecked = useRef(false);
  useEffect(() => {
    if (seatRestoreChecked.current || !interactive) return;
    seatRestoreChecked.current = true;
    const d = peekRestoredDraft<SeatDraft>(SEAT_DRAFT_FORM);
    if (d && hall.scope.tables.some((t) => t.id === d.tableId)) setSeatId(d.tableId);
  }, [interactive, hall.scope.tables]);

  const { scope, day, nowMin, isToday, finder, fits } = hall;
  const fitRange = `${formatClock(finder.startMin)}–${formatClock(finder.startMin + finder.durationMin)}`;

  // Сколько карточек минимальной ширины помещается в ряд — меню «Столов в ряд» не
  // предлагает больше (иначе выбрано 5, а на экране 4).
  const rootRef = useRef<HTMLDivElement>(null);

  // Сменили день — столы мягко въезжают со стороны листания (вперёд — справа, назад —
  // слева). Анимируется весь блок, карточки не пересоздаются (docs/motion.md).
  const shownDate = useRef(day.businessDate);
  useLayoutEffect(() => {
    const prev = shownDate.current;
    shownDate.current = day.businessDate;
    const el = rootRef.current;
    if (!el || prev === day.businessDate) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const dx = day.businessDate > prev ? 16 : -16;
    el.animate(
      [{ opacity: 0.35, transform: `translateX(${dx}px)` }, { opacity: 1, transform: "none" }],
      { duration: 380, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
    );
  }, [day.businessDate]);
  const { setFitColumns } = hall;
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => setFitColumns(Math.max(1, Math.floor((el.clientWidth + 16) / (HALL_CARD_MIN_PX + 16))));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
      setFitColumns(null);
    };
  }, [setFitColumns]);

  const groups = useMemo(() => hallGroups(day.halls, scope.tables, hall.hallIds), [day.halls, scope.tables, hall.hallIds]);

  // Подсветка стола — общая (`hall.flashTable`): её ставят и действия из мини-карточки.
  const highlight = hall.flashTable;

  const { arriving, arrive, decline, keepSeated, finish, lateAsk, undo, cashierDialog } = useReservationActions();
  const menuOf = useReservationMenu({ arrive, finish });
  /** Все столы резерва (у мероприятия их несколько), стол карточки — первым: его подсвечивают. */
  const tablesOf = (r: { tableIds: string[] }, t: HallTable) =>
    [t, ...day.tables.filter((x) => x.id !== t.id && r.tableIds.includes(x.id))];
  const pointer = usePointerMenu();
  const passMark = usePassMark();
  const hookahMark = useHookahMark();
  const drag = useTableDrag({ enabled: interactive, onDone: highlight });
  // Начали тащить — окно посадки закрывается.
  useEffect(() => {
    if (drag.dragging) setSeatId(null);
  }, [drag.dragging]);

  // Модели карточек — по броням с неподтверждёнными переносами (карточка сразу на новом
  // столе); пересчёт только при смене данных, а не на каждой перерисовке во время переноса.
  const { isPast } = hall;
  const models = useMemo(() => {
    const out = new Map<string, TableCardModel<HallDayReservation>>();
    const rows = [...drag.occupancy, ...hall.cash];
    for (const g of groups) for (const t of g.tables) out.set(t.id, tableCard(t, rows, nowMin, isToday, isPast, hall.cashier.get(t.id) ?? null));
    return out;
  }, [groups, drag.occupancy, hall.cash, nowMin, isToday, isPast, hall.cashier]);

  // «Разместить» за стол «Занят по кассе» — сначала вопрос (окно посадки открывается после «Посадить»).
  const { confirm, dialog: seatConfirm } = useConfirm();
  const openSeat = useCallback(async (t: HallTable) => {
    const question = cashierSeatQuestion([{ code: t.code, order: hall.cashier.get(t.id) }], hall.day.timezone);
    if (question && !(await confirm({ tone: "warning", title: `Стол ${t.code} занят по кассе`, description: question, confirmLabel: "Посадить" }))) return;
    setSeatId(t.id);
  }, [confirm, hall.cashier, hall.day.timezone]);

  // «Разместить ещё гостей» из мини-карточки: окно посадки у этого стола. Открывается
  // после того, как панель закрылась и вернула фокус (иначе окно закрылось бы следом).
  const { seatRequest, requestSeat } = hall;
  useEffect(() => {
    if (!seatRequest || !interactive) return;
    const timer = window.setTimeout(() => {
      setSeatId(seatRequest);
      requestSeat(null);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [seatRequest, interactive, requestSeat]);

  const book = useCallback((t: HallTable) => {
    setSeatId(null);
    // Из подбора — с его условиями: время, гости, продолжительность, PlayStation, VIP.
    hall.openBooking(hall.finderOpen ? { tableIds: [t.id], ...finder } : { tableIds: [t.id] });
  }, [hall, finder]);

  const seated = useCallback((t: HallTable, result: SeatedResult, party: number, guest: GuestHit | null) => {
    setSeatId(null);
    highlight(t.id);
    const who = guest ? `${firstName(guest)}, ${guestCount(party)}` : guestCount(party);
    toast.success(`Стол ${t.code} занят · ${who}`, {
      duration: UNDO_TOAST_MS,
      action: { label: "Отменить", onClick: () => void undo(result, t.id) },
    });
  }, [highlight, undo]);

  // «Не используется сегодня» — из окна посадки (закрыть) и с карточки закрытого стола (вернуть).
  const [reopening, setReopening] = useState<ReadonlySet<string>>(new Set());
  // Уведомление «не используется» с «Отменить»: когда стол вернули, оно уже не нужно.
  const closedToasts = useRef(new Map<string, string | number>());
  const setClosed = useCallback(async (t: HallTable, closed: boolean, reason = ""): Promise<void> => {
    await hall.apply(await setTableClosedToday(t.id, closed, reason));
    highlight(t.id);
    const shown = closedToasts.current.get(t.id);
    if (shown !== undefined) toast.dismiss(shown);
    closedToasts.current.delete(t.id);
    if (closed) {
      closedToasts.current.set(t.id, toast.success(`Стол ${t.code} не используется сегодня`, {
        duration: UNDO_TOAST_MS,
        action: { label: "Отменить", onClick: () => void reopen(t) },
      }));
    } else {
      toast.success(`Стол ${t.code} снова в работе`);
    }
    // reopen объявлен ниже и стабилен через useCallback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hall, highlight]);
  const reopen = useCallback(async (t: HallTable) => {
    setReopening((s) => new Set(s).add(t.id));
    try {
      await setClosed(t, false);
    } catch (e) {
      toast.error(errorText(e, "Не удалось вернуть стол"));
    } finally {
      setReopening((s) => {
        const next = new Set(s);
        next.delete(t.id);
        return next;
      });
    }
  }, [setClosed]);

  return (
    <div ref={rootRef} className="space-y-8">
      {groups.map((g) => (
        <section key={g.id} aria-label={g.name ?? undefined}>
          {g.name && <h3 className="mb-3 text-base font-semibold">{g.name}</h3>}
          {/* Карточки одной высоты (раскладка — в `TableCard`). Отступ между рядами —
              нижним полем обёртки карточки. Столов в ряд — «Авто» или выбор в «Залы и раскладка». */}
          <div
            key={hall.hallIds?.join(",") ?? "all"}
            className="-mb-4 grid gap-x-4"
            // «Авто» — сколько влезает карточек комфортной ширины; выбранное число — потолок,
            // уже `HALL_CARD_MIN_PX` карточка не сжимается (ряд тогда короче).
            style={{
              gridTemplateColumns: hall.columns
                ? `repeat(auto-fill, minmax(max(min(100%, ${HALL_CARD_MIN_PX}px), calc((100% - ${hall.columns - 1} * 1rem) / ${hall.columns})), 1fr))`
                : `repeat(auto-fill, minmax(min(100%, ${HALL_CARD_AUTO_PX}px), 1fr))`,
            }}
          >
            {g.tables.map((t, i) => {
              const model = models.get(t.id)!;
              // Пропуск — гостям, которых ждём за этим столом (или следующим за сидящими).
              const passFor = model.kind === "free" || model.kind === "cashier" ? null
                : [model.main, model.following].find((x) => x && showPassReminder(x, nowMin, isToday)) ?? null;
              const pass: CardPass | null = passFor && {
                r: passFor,
                forTime: passFor === model.main ? null : formatClock(passFor.startMin),
                plates: passPlates(passFor),
                ordered: passMark.ordered(passFor),
                busy: passMark.busy(passFor),
                onToggle: (next) => void passMark.toggle(passFor, next),
              };
              // Кальян к приходу: пока не передан — у гостей в теле карточки (и когда сели),
              // у следующих — за 15 минут до начала.
              const hookahFor = model.kind === "unclosed" ? null : hookahCardFor(model.main, model.following, nowMin, isToday);
              const hookah: CardHookah | null = hookahFor && {
                r: hookahFor,
                forTime: hookahFor === model.main ? null : formatClock(hookahFor.startMin),
                handed: hookahMark.handed(hookahFor),
                busy: hookahMark.busy(hookahFor),
                onToggle: (next) => void hookahMark.toggle(hookahFor, next),
              };
              const card = (
                <TableCard
                  table={t}
                  model={model}
                  fit={fits?.get(t.id)}
                  fitRange={fitRange}
                  canAct={canAct}
                  interactive={interactive}
                  isToday={isToday}
                  flash={hall.flash?.tableId === t.id ? hall.flash.tone : null}
                  selected={interactive && isToday && seatId === t.id}
                  arriving={model.main !== null && arriving.has(model.main.id)}
                  onSeat={() => void openSeat(t)}
                  onBook={() => book(t)}
                  onArrive={(r) => void arrive(r, tablesOf(r, t))}
                  onOpen={(r) => hall.selectReservation(r.id)}
                  onOpenGuest={hall.canViewGuests ? (r) => hall.selectReservation(r.id, "guest") : undefined}
                  onRowMenu={interactive ? (e, r) => pointer.open(e, menuOf(r, tablesOf(r, t))) : undefined}
                  variant={hall.cardVariant}
                  // Несохранённую посадку по кассе не перетащить: пересадка — из её панели.
                  drag={drag.cardDrag(t, model.main && isCashRow(model.main) ? { ...model, main: null } : model)}
                  match={model.main ? hall.matches.get(model.main.id) ?? null : null}
                  onDecline={(r) => void decline(r)}
                  onClose={(r) => void finish(r, tablesOf(r, t))}
                  onKeep={(r) => void keepSeated(r)}
                  onReopen={() => void reopen(t)}
                  reopening={reopening.has(t.id)}
                  pass={pass}
                  hookah={hookah}
                  timezone={hall.day.timezone}
                  nowMin={nowMin}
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
                  // Правая кнопка — те же действия, что на карточке и в мини-карточке резерва.
                  onContextMenu={interactive ? (e) => pointer.open(e, model.kind === "free" || model.kind === "cashier"
                    ? freeTableMenu({ isToday, onSeat: () => void openSeat(t), onBook: () => book(t) })
                    : model.kind === "closed"
                      ? (isToday ? [{ label: "Вернуть в работу", icon: <RotateCcw />, onSelect: () => void reopen(t) }] : [])
                      : [
                        ...(model.main ? menuOf(model.main, tablesOf(model.main, t)) : []),
                        // После «Нет» стол занят по кассе, а ждущий резерв — действиями отсюда.
                        ...(model.main && isCashRow(model.main) && model.following?.state === "booked"
                          ? menuOf(model.following, tablesOf(model.following, t))
                            .filter((a) => a.label === "Открыть" || a.label === "Пришли" || a.label === "Не пришли")
                            .map((a, n) => ({ ...a, label: `${a.label}: резерв ${formatClock(model.following!.startMin)}`, separatorBefore: n === 0 }))
                          : []),
                        // Занят или ждёт гостей — подсадить ещё компанию (499).
                        ...(isToday
                          ? [{ label: "Разместить ещё гостей", icon: <Armchair />, // Гости по кассе сначала записываются — иначе вторая компания встала бы вместо них.
                            onSelect: () => (model.main && isCashRow(model.main) ? hall.openCash(t.id, "add") : setSeatId(t.id)), separatorBefore: true }]
                          : []),
                        // Занятый стол: резерв на потом — в подборе на его время, иначе «Новый резерв».
                        {
                          label: fits?.get(t.id)?.ok ? `Резерв на ${formatClock(finder.startMin)}` : "Новый резерв",
                          icon: <CalendarPlus />,
                          onSelect: () => book(t),
                          separatorBefore: true,
                        },
                      ]) : undefined}
                  onCloseToday={async (reason) => {
                    await setClosed(t, true, reason);
                    setSeatId(null);
                  }}
                >
                  {card}
                </SeatAnchor>
              );
            })}
          </div>
        </section>
      ))}
      <LateArrivalDialog ask={lateAsk} />
      {cashierDialog}
      {seatConfirm}
      {pointer.element}
      {drag.dialog}
    </div>
  );
}

/** Карточка — точка привязки окна «Разместить за столом N». */
function SeatAnchor({
  table,
  open,
  onOpenChange,
  style,
  defaultParty,
  onBook,
  onSeated,
  onContextMenu,
  onCloseToday,
  children,
}: {
  table: HallTable;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  style: CSSProperties;
  defaultParty: number;
  onBook: () => void;
  onSeated: (result: SeatedResult, party: number, guest: GuestHit | null) => void;
  onContextMenu?: (e: MouseEvent) => void;
  onCloseToday: (reason: string) => Promise<void>;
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
      <PopoverAnchor ref={anchor} className="table-row-in mb-4" style={style} onContextMenu={onContextMenu}>
        {children}
      </PopoverAnchor>
      <PopoverContent
        side="bottom"
        align="center"
        sideOffset={8}
        collisionPadding={12}
        // С предупреждениями окно бывает выше места у карточки — тогда прокручивается.
        className="max-h-[var(--radix-popover-content-available-height)] w-[340px] max-w-[calc(100vw-24px)] overflow-y-auto overscroll-contain p-0"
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
          const target = opener.current?.isConnected ? opener.current : (anchor.current?.querySelector<HTMLElement>("[data-card-hit]") ?? anchor.current?.querySelector<HTMLElement>('[role="group"]'));
          target?.focus();
        }}
      >
        <SeatPopover
          table={table}
          defaultParty={defaultParty}
          onBook={onBook}
          onClose={() => onOpenChange(false)}
          onSeated={onSeated}
          onCloseToday={onCloseToday}
        />
      </PopoverContent>
    </Popover>
  );
}
