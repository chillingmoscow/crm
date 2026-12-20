"use client";

import { useEffect, useRef, useState } from "react";
import { useExitValue } from "@/hooks/use-exit-value";
import {
  ArrowLeftRight, Ban, Check, DoorOpen, Merge, ReceiptText, UserX,
} from "lucide-react";
import { toast } from "sonner";
import { useGuestCard } from "@/components/crm/guest-card";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { useDiscardGuard } from "@/components/shared/discard-changes-dialog";
import { TimeCombobox } from "@/components/shared/time-combobox";
import { Button } from "@/components/ui/button";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { Field } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/lib/actions/error-text";
import { contactValid, dayLabel, durationOptions, guestInput, type BookingGuest } from "@/lib/hall/booking";
import { otherGuestsChoices } from "@/lib/hall/cash-seating";
import type { HallDayReservation } from "@/lib/hall/map";
import {
  departureWindow, extendBase, extendOptions, MAX_DURATION_MIN, nextOnTables, type DepartureWindow,
} from "@/lib/hall/mini-card";
import { reservationBadge } from "@/lib/hall/reservations";
import { statusChoices, type StatusChoice } from "@/lib/hall/status-choices";
import { canSwap } from "@/lib/hall/swap";
import { dayMinutesToIso, formatClock, formatDuration, parseDuration } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { cn } from "@/lib/utils";
import { guestCardActions, reservationCommand } from "./hall-actions";
import { useHall, type ReservationIntent } from "./hall-context";
import { LateArrivalDialog } from "./late-arrival-dialog";
import { useReservationEdit, useReservationMove, type PanelParts } from "./reservation-edit";
import { useReservationSwap } from "./reservation-swap";
import { ReservationViewBody, useReservationHeader, type GuestRef } from "./reservation-view";
import { ReservationStatusMenu } from "./status-menu";
import { firstName } from "./table-card";
import { UNDO_TOAST_MS, useReservationActions, useWideScreen } from "./use-reservation-actions";
import { useSeatedEdit } from "./use-seated-edit";

/**
 * Мини-карточка брони — панель «Просмотр» (DS «Боковая панель», тип Б;
 * прототип `hostess-floor.html`). Открывается по брони, выбранной в «Столах»,
 * «Резервах» или «Таймлайне» (`selectReservation`).
 *
 * Шапка: гость, статус, телефон и группа. Имя гостя — кнопка (синеет при наведении,
 * DS «Кликабельное имя»): полная карточка гостя (`useGuestCard`) открывается в этой
 * же панели режимом «guest», «Назад» возвращает к резерву. Аватар с фото по
 * наведению показывает крупное фото. Сводка: сидят
 * (таймер и полоска срока) или время, стол, депозит, откуда, машины,
 * пожелания; метки гостя; «Что важно знать»; история одной полосой. У
 * посадки без гостя — поиск, чтобы записать визит гостю (`update` с `guest`).
 *
 * Действия — только в подвале и только на широком экране, с правом: резерв —
 * «Отменить резерв», «Не пришли», «Изменить», «Пришли» (пересаживают только
 * сидящих, стол резерва меняют в «Изменить»); сидят — «Пересадить», «Продлить»,
 * «Закрыть стол». «Изменить» и «Пересадить» меняют содержимое этой же панели
 * (`reservation-edit.tsx`). В прошедшем дне — только закрыть оставшееся:
 * резерв «ждём» — «Отменить резерв» и «Не пришли» (право отмены), стол «сидят» — «Закрыть стол» со
 * временем ухода (право менять брони). Отказ базы показывается здесь же.
 */
export function ReservationDrawer({ open, reservationId, intent, onClose }: {
  open: boolean;
  reservationId: string;
  /** Сразу открыть шаг: правка, пересадка, продление, подтверждение неявки или отмены. */
  intent?: ReservationIntent;
  onClose: () => void;
}) {
  const { day } = useHall();
  const live = day.reservations.find((x) => x.id === reservationId) ?? null;
  // Бронь пропала из дня (перенесли на другой день) — панель доигрывает уход с последней копией.
  const last = useRef<HallDayReservation | null>(live);
  if (live) last.current = live;
  const r = live ?? last.current;
  if (!r) return null;
  return <ReservationPanel r={r} gone={live === null} open={open && live !== null} intent={intent} onClose={onClose} />;
}

type Mode = "view" | "edit" | "adjust" | "move" | "swap" | "guest";
const FROZEN_TEXT = "Нет ответа от сервера. Повторите: уйдёт та же причина, двойной записи не будет";
type ConfirmKind = "no_show" | "cancel";
/** Открытое подтверждение: что и по какой ревизии брони (её видела хостес, открывая окно). */
type Confirm = { kind: ConfirmKind; revision: number };

/** Первое поле шага — фокус после «Изменить», «Пересадить» и смены шага (кнопка, по которой нажали, пропала). */
const FIRST_FIELD = 'input:not([disabled]), textarea:not([disabled]), [role="combobox"]:not([aria-disabled="true"]), [role="radio"], button:not([disabled])';

function ReservationPanel({ r, gone, open, intent, onClose }: {
  r: HallDayReservation;
  intent?: ReservationIntent;
  /** Брони больше нет в этом дне (перенесли на другой день, удалили): на экране — последняя копия. */
  gone: boolean;
  open: boolean;
  onClose: () => void;
}) {
  const hall = useHall();
  const { day, nowMin, isToday, isPast, today } = hall;
  const wide = useWideScreen();
  const active = r.state === "booked" || r.state === "seated";
  // Телефон — только просмотр; прошедший день — только закрыть оставшееся (`pastAct`).
  const canAct = day.canManage && !isPast && wide && active;
  const pastAct = isPast && wide && !gone && ((r.state === "booked" && day.canCancel) || (r.state === "seated" && day.canManage));

  const [mode, setModeState] = useState<Mode>("view");
  // Карточку гостя смотрят и без права менять резервы (телефон, прошедший день).
  const shownMode: Mode = mode === "guest" || canAct ? mode : "view";
  const [error, setError] = useState<string | null>(null);
  // Содержимое въезжает при смене режима, а не при открытии панели (её выезд — свой).
  const [switched, setSwitched] = useState(false);
  const setMode = (m: Mode) => {
    setError(null);
    setSwitched(true);
    setModeState(m);
  };
  const toView = () => setMode("view");
  // «Назад» из правки с изменениями спрашивает, как и закрытие панели (`guard` — ниже).
  const backGuard = useRef<(action: () => void) => void>((action) => action());
  const edit = useReservationEdit({ r, active: mode === "edit", gone, onBack: () => backGuard.current(toView), onSaved: toView, onClosed: toView });
  const move = useReservationMove({ r, active: mode === "move", gone, onBack: toView, onMoved: toView, onClosed: toView });
  const swap = useReservationSwap({ r, active: mode === "swap", gone, onBack: toView, onSwapped: toView, onClosed: toView });
  const adjust = useSeatedEdit({ r, active: mode === "adjust", gone, onBack: () => backGuard.current(toView), onSaved: toView, onClosed: toView });
  const { arriving, arrive, otherGuests, mergeActions, reopen, lateAsk, finish, undo, requestFor, forget, cashierDialog } = useReservationActions();
  // Полная карточка гостя в этой же панели. Правки перечитывают день: имя, телефон
  // и метки в резерве обновятся (перечитывает серверное действие, не revalidatePath —
  // см. CLAUDE.md про запись адреса во время действия).
  const card = useGuestCard({
    venueId: hall.venueId,
    actions: guestCardActions,
    onChanged: () => hall.refresh(),
    onClosed: toView,
    onBack: () => card.requestClose(),
    allowArchive: false,
  });
  // Шапка карточки гостя — сразу из резерва (имя, фото, группа), тело — заглушкой до ответа.
  const openGuestCard = (g: GuestRef) => {
    setMode("guest");
    void card.openGuest(g.id, { name: g.name, photoUrl: g.photoUrl ?? null, group: g.group ?? null, discount: g.discount ?? null });
  };

  const tables = r.tableIds.map((id) => day.tables.find((t) => t.id === id)).filter((t): t is HallTable => !!t);
  const guest = r.guest;
  const badge = reservationBadge(r, day.reservations, nowMin, isToday, isPast);

  // «Не пришли» и «Отменить бронь»: подтверждение с необязательной причиной.
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [reason, setReason] = useState("");
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const openConfirm = (kind: ConfirmKind) => {
    const c = { kind, revision: r.revision };
    setReason("");
    // Попытка с неизвестным исходом ещё не разрешена — сказать, почему причина закреплена.
    setConfirmError(sent[confirmKey(c)] ? FROZEN_TEXT : null);
    setConfirm(c);
  };
  // Попытка, исход которой неизвестен (ответ не дошёл: связь оборвалась), закрепляет
  // ключ и отправленную причину: повтор уходит ровно с ними, и база вернёт прежний
  // результат, если запись прошла. Пока так, причина не правится. Ответ базы с
  // отказом значит «ничего не записано»: закреплённое снимается, следующая попытка —
  // с новым ключом и тем, что введено.
  const [sent, setSent] = useState<Record<string, { reason: string | null }>>({});
  const confirmKey = (c: Confirm) => `${c.kind}:${r.id}:${c.revision}`;
  const frozen = confirm ? sent[confirmKey(confirm)] : undefined;
  // Бронь изменилась, пока окно открыто (посадили с другого устройства, или попытка с
  // неизвестным исходом на самом деле прошла): окно закрывается — команда ушла бы не к
  // той брони, что видела хостес.
  useEffect(() => {
    if (!confirm || confirmBusy) return;
    if (r.revision === confirm.revision && r.state === "booked") return;
    setConfirm(null);
    toast.info(r.state === "booked" ? "Резерв изменили — посмотрите его ещё раз" : "Резерв уже в другом состоянии");
  }, [confirm, confirmBusy, r.revision, r.state]);
  const closeBooking = async (c: Confirm) => {
    if (confirmBusy) return;
    const action = c.kind;
    const key = confirmKey(c);
    const input = sent[key] ?? { reason: reason.trim() || null };
    setConfirmBusy(true);
    setConfirmError(null);
    try {
      let result;
      try {
        result = await reservationCommand(action, { id: r.id, revision: c.revision, request: requestFor(key), input });
      } catch {
        setSent((m) => ({ ...m, [key]: input }));
        setConfirmError(FROZEN_TEXT);
        return;
      }
      let done: { id: string; revision: number };
      try {
        done = await hall.apply(result);
      } catch (e) {
        forget(key);
        setSent((m) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== key)));
        setConfirmError(errorText(e, action === "cancel" ? "Не удалось отменить резерв" : "Не удалось отметить неявку"));
        return;
      }
      forget(key);
      // Как посадку и закрытие стола, отмену и неявку можно вернуть своим действием в течение 5 минут.
      toast.success(action === "cancel"
        ? `Резерв на ${formatClock(r.startMin)} отменён · ${firstName(guest)}`
        : `Неявка записана · ${firstName(guest)}, ${formatClock(r.startMin)}`, {
        duration: UNDO_TOAST_MS,
        action: { label: "Отменить", onClick: () => void undo(done, null, action) },
      });
      setConfirm(null);
      onClose();
    } finally {
      setConfirmBusy(false);
    }
  };

  // «Продлить»: +30 мин, +1 ч или своя продолжительность; депозит пересчитает база.
  const [extendOpen, setExtendOpen] = useState(false);
  const [custom, setCustom] = useState<number | null>(null);
  const [extendPending, setExtendPending] = useState<number | null>(null);
  const [extendError, setExtendError] = useState<string | null>(null);
  const extendTo = async (durationMin: number) => {
    if (extendPending !== null) return;
    const key = `extend:${r.id}:${r.revision}:${durationMin}`;
    setExtendPending(durationMin);
    setExtendError(null);
    try {
      await hall.apply(await reservationCommand("extend", { id: r.id, revision: r.revision, request: requestFor(key), input: { durationMin } }));
      toast.success(`Резерв продлён до ${formatClock(r.startMin + durationMin)}`);
      setExtendOpen(false);
    } catch (e) {
      setExtendError(errorText(e, "Не удалось продлить резерв"));
    } finally {
      setExtendPending(null);
    }
  };
  const nextBooking = nextOnTables(r, day.reservations);

  // «Закрыть стол» прошедшего дня: когда ушли гости (по умолчанию — конец брони).
  const departure = pastAct && r.state === "seated" ? departureWindow(r, nowMin, day.dayStartHour) : null;
  const [departOpen, setDepartOpen] = useState(false);
  const [departMin, setDepartMin] = useState<number | null>(null);
  const [departError, setDepartError] = useState<string | null>(null);
  const closeAt = async (min: number) => {
    const at = dayMinutesToIso(day.businessDate, min, day.timezone);
    const ok = await finish(r, tables, setDepartError, { min, at });
    if (ok) {
      setDepartOpen(false);
      onClose();
    }
  };

  // Посадка без гостя: найти гостя и записать визит ему.
  const attachable = canAct && r.state === "seated" && r.guestId === null;
  const [attach, setAttach] = useState<BookingGuest | null>(null);
  const [attachPending, setAttachPending] = useState(false);
  const attachReady = attach?.kind === "existing"
    || (attach?.kind === "new" && attach.name.trim() !== "" && contactValid(attach.contactKind, attach.contact));
  const attachGuest = async () => {
    if (!attach || !attachReady || attachPending) return;
    const input = { guest: guestInput(attach) };
    const key = `update:${r.id}:${r.revision}:${JSON.stringify(input)}`;
    setAttachPending(true);
    setError(null);
    try {
      await hall.apply(await reservationCommand("update", { id: r.id, revision: r.revision, request: requestFor(key), input }));
      toast.success(`Визит записан гостю ${attach.kind === "existing" ? attach.guest.name : attach.name.trim()}`);
      setAttach(null);
    } catch (e) {
      setError(errorText(e, "Не удалось записать визит гостю"));
    } finally {
      setAttachPending(false);
    }
  };

  const busy = arriving.has(r.id) || attachPending;

  // Открыли из меню действий — сразу нужный шаг, один раз за открытие панели.
  const intentDone = useRef(false);
  useEffect(() => {
    if (intentDone.current || !intent) return;
    intentDone.current = true;
    if (intent === "edit" && canAct && r.state === "booked") {
      edit.begin();
      setMode("edit");
    } else if (intent === "edit" && canAct && r.state === "seated" && !r.carriedFrom) {
      adjust.begin();
      setMode("adjust");
    } else if (intent === "move" && canAct && r.state === "seated") {
      move.begin();
      setMode("move");
    } else if (intent === "swap" && canAct && canSwap(r)) {
      swap.begin();
      setMode("swap");
    } else if (intent === "extend" && canAct && r.state === "seated") {
      setCustom(null);
      setExtendError(null);
      setExtendOpen(true);
    } else if ((intent === "cancel" || intent === "no_show") && (canAct || pastAct) && r.state === "booked") {
      openConfirm(intent);
    } else if (intent === "guest" && r.guest && hall.canViewGuests) {
      openGuestCard(r.guest);
    }
    // Только при открытии панели: дальше шаги переключают кнопки.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const viewFooter = (() => {
    if (pastAct && r.state === "booked") {
      return (
        <>
          <Button variant="outline" disabled={busy} onClick={() => openConfirm("cancel")}>Отменить резерв</Button>
          <Button disabled={busy} onClick={() => openConfirm("no_show")}>
            <UserX />
            Не пришли
          </Button>
        </>
      );
    }
    if (pastAct && departure) {
      return (
        <Button
          disabled={busy}
          onClick={() => {
            setDepartMin(departure.initial);
            setDepartError(null);
            setDepartOpen(true);
          }}
        >
          Закрыть стол
        </Button>
      );
    }
    if (!canAct) return undefined;
    if (attach) {
      return (
        <>
          <Button variant="outline" disabled={attachPending} onClick={() => setAttach(null)}>Отмена</Button>
          <Button disabled={!attachReady} status={attachPending ? "pending" : undefined} onClick={() => void attachGuest()}>
            <Check />
            Записать визит гостю
          </Button>
        </>
      );
    }
    if (r.state === "booked") {
      return (
        <>
          {/* Неявку база принимает только после начала брони — до него кнопки нет. */}
          {/* Пересаживают только тех, кто уже сидит; стол резерва меняют в «Изменить». */}
          {/* Четыре текстовые кнопки в подвал не влезают: отмена и неявка — значками с подсказкой. */}
          <Button variant="outline" size="icon" className="shrink-0" disabled={busy} aria-label="Отменить резерв" data-tip="Отменить резерв" onClick={() => openConfirm("cancel")}>
            <Ban />
          </Button>
          {isToday && nowMin >= r.startMin && (
            <Button variant="outline" size="icon" className="shrink-0" disabled={busy} aria-label="Не пришли" data-tip="Не пришли" onClick={() => openConfirm("no_show")}>
              <UserX />
            </Button>
          )}
          <Button variant="outline" disabled={busy} onClick={() => { edit.begin(); setMode("edit"); }}>Изменить</Button>
          {isToday && (
            <Button
              disabled={busy}
              status={arriving.has(r.id) ? "pending" : undefined}
              onClick={() => void arrive(r, tables, setError).then((ok) => ok && onClose())}
            >
              <Check />
              Пришли
            </Button>
          )}
        </>
      );
    }
    return (
      <>
        {/* Гости прошлого дня, стол которых не закрыли, не правятся — только закрыть. */}
        {!r.carriedFrom && (
          <Button variant="outline" disabled={busy} onClick={() => { adjust.begin(); setMode("adjust"); }}>Изменить</Button>
        )}
        <Button variant="outline" disabled={busy} onClick={() => { move.begin(); setMode("move"); }}>Пересадить</Button>
        <Popover
          open={extendOpen}
          onOpenChange={(o) => {
            if (extendPending !== null) return;
            setExtendOpen(o);
            if (o) {
              setCustom(null);
              setExtendError(null);
            }
          }}
        >
          <PopoverTrigger asChild>
            <Button variant="outline" disabled={busy}>Продлить</Button>
          </PopoverTrigger>
          <PopoverContent
            side="top"
            align="end"
            sideOffset={8}
            className="w-80 p-4"
            onEscapeKeyDown={(e) => {
              // Esc закрыл раскрытый список «Своей продолжительности» — окно «Продлить» остаётся.
              const target = e.target instanceof Element ? e.target : null;
              if (target?.closest('[role="combobox"][aria-expanded="true"]')) e.preventDefault();
            }}
          >
            <ExtendForm
              r={r}
              nowMin={isToday ? nowMin : null}
              custom={custom}
              onCustom={setCustom}
              pending={extendPending}
              error={extendError}
              nextText={nextBooking ? `дальше на ${nextBooking.tableIds.length > 1 ? "этих столах" : "этом столе"} резерв в ${formatClock(nextBooking.startMin)} · ${firstName(nextBooking.guest)}` : "дальше на этом столе резервов нет"}
              deposit={r.deposit !== null && tables.some((t) => t.isVip)}
              onExtend={(m) => void extendTo(m)}
            />
          </PopoverContent>
        </Popover>
        <Button
          disabled={busy}
          status={arriving.has(r.id) ? "pending" : undefined}
          onClick={() => void finish(r, tables, setError).then((ok) => ok && onClose())}
        >
          Закрыть стол
        </Button>
      </>
    );
  })();

  // «Это другие гости» — те же действия, что в меню стола: на планшете правой кнопки нет.
  // Приход, отмеченный кассой, откатывается и после расчёта — стол уже закрыт (`canAct` — нет).
  const otherGuestsActions = !day.canManage || !wide || !isToday ? []
    : otherGuestsChoices(r, tables, day.openOrders, day.dayStartHour * 60).map(({ key, tableId, label }) => ({
      key, label,
      run: tableId === null
        ? () => void otherGuests(r, tables, setError).then((ok) => ok && onClose())
        : () => hall.openSplit(r.id, tableId),
    }));

  // «Поменять столами» — то же действие, что в меню стола (на планшете правой кнопки нет).
  const sideActions = [
    ...(canAct && canSwap(r) ? [{ key: "swap", label: "Поменять столами", icon: <ArrowLeftRight />, run: () => { swap.begin(); setMode("swap"); } }] : []),
    ...otherGuestsActions.map((x) => ({ ...x, icon: <ReceiptText /> })),
    ...(day.canManage && wide && isToday && !gone
      ? mergeActions(r).map((x) => ({ key: x.key, label: x.label, icon: <Merge />, run: () => void x.run().then((ok) => ok && onClose()) }))
      : []),
  ];

  // Статус в шапке — выпадашка: обычные шаги теми же действиями, что кнопки подвала, и шаг назад
  // (`reopen`) в любое время сегодня. Телефон и чужая копия (резерв ушёл из дня) — только бейдж.
  const choices = wide && !gone && mode === "view" && !attach
    ? statusChoices(r, { isToday, isPast, nowMin, canManage: day.canManage, canCancel: day.canCancel })
    : [];
  const pickStatus = (c: StatusChoice) => {
    setError(null);
    if (c.step === "arrive") void arrive(r, tables, setError).then((ok) => ok && onClose());
    else if (c.step === "finish") void finish(r, tables, setError).then((ok) => ok && onClose());
    else if (c.step === "no_show" || c.step === "cancel") openConfirm(c.step);
    else if (c.step === "reopen") void reopen(r, tables, setError);
  };

  const header = useReservationHeader(r, tables);
  const viewParts: PanelParts = {
    title: header.title,
    description: header.description,
    body: (
      <>
      <ReservationViewBody
        r={r}
        error={error}
        attach={attachable ? { value: attach, onChange: setAttach } : null}
        onOpenGuest={openGuestCard}
      />
      {sideActions.length > 0 && (
        <div className="mt-4 flex flex-col items-start">
          {sideActions.map((x) => (
            <Button key={x.key} variant="ghost" size="sm" disabled={busy} className="-ml-3 text-muted-foreground" onClick={x.run}>
              {x.icon}
              {x.label}
            </Button>
          ))}
        </div>
      )}
      </>
    ),
    footer: viewFooter,
    dirty: false,
  };
  const guestParts: PanelParts = {
    title: card.title,
    description: card.description,
    body: card.body,
    footer: card.footer,
    dirty: card.dirty,
    stepKey: card.detail ? "ready" : "loading",
  };
  const parts =
    shownMode === "edit" ? edit.parts : shownMode === "adjust" ? adjust.parts : shownMode === "move" ? move.parts : shownMode === "swap" ? swap.parts : shownMode === "guest" ? guestParts : viewParts;
  const { guard, dialog } = useDiscardGuard(
    (shownMode === "edit" && edit.parts.dirty) || (shownMode === "guest" && card.dirty),
    shownMode === "guest" ? "Изменения карточки гостя не сохранятся." : "Изменения резерва не сохранятся.",
  );
  backGuard.current = guard;
  // Окно подтверждения уходит с прежними текстами (после «Отменить бронь» не мелькает «неявка»).
  const shownConfirm = useExitValue(confirm?.kind ?? null);

  // «Изменить», «Пересадить», шаг правки: нажатая кнопка пропала — фокус на первое поле шага.
  const bodyRef = useRef<HTMLDivElement>(null);
  const stepKey = `${shownMode}:${parts.stepKey ?? ""}`;
  useEffect(() => {
    if (!switched || shownMode === "view") return;
    const field = bodyRef.current?.querySelector<HTMLElement>(FIRST_FIELD);
    field?.focus({ preventScroll: true });
  }, [switched, shownMode, stepKey]);


  const who = `${firstName(guest)}, ${dayLabel(day.businessDate, today)} в ${formatClock(r.startMin)}`;

  return (
    <>
      <EditDrawer
        open={open}
        onOpenChange={(next) => {
          if (!next) guard(onClose);
        }}
        title={parts.title}
        description={parts.description}
        titleLeading={shownMode === "guest" ? card.titleLeading : undefined}
        titleAccessory={
          shownMode === "view" ? <ReservationStatusMenu badge={badge} choices={choices} busy={busy} onPick={pickStatus} /> : shownMode === "guest" ? card.titleAccessory : undefined
        }
        headerBottom={parts.headerBottom}
        onEscapeKeyDown={(e) => {
          // Esc закрыл раскрытый список (время, поиск гостя) — панель остаётся.
          const target = e.target instanceof Element ? e.target : null;
          if (target?.closest('[role="combobox"][aria-expanded="true"]')) e.preventDefault();
        }}
        footer={parts.footer}
      >
        <div ref={bodyRef} key={shownMode} className={cn("flex flex-col gap-5", switched && shownMode === "view" && "motion-step-in")}>
          {parts.body}
        </div>
      </EditDrawer>
      {dialog}
      {card.dialogs}
      <LateArrivalDialog ask={lateAsk} />
      {cashierDialog}
      <DepartureDialog
        open={departOpen && departure !== null}
        onOpenChange={(o) => {
          if (!arriving.has(r.id)) setDepartOpen(o);
        }}
        tables={tables}
        window={departure}
        value={departMin}
        onChange={setDepartMin}
        pending={arriving.has(r.id)}
        error={departError}
        onClose={(min) => void closeAt(min)}
      />
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(o) => { if (!o) setConfirm(null); }}
        tone="destructive"
        icon={shownConfirm === "no_show" ? UserX : Ban}
        title={shownConfirm === "cancel" ? `Отменить резерв: ${who}?` : `Отметить неявку: ${who}?`}
        confirmLabel={shownConfirm === "cancel" ? "Отменить резерв" : "Отметить неявку"}
        consequences={[
          ...(tables.length && !isPast
            ? [{ text: tables.length > 1 ? `Столы ${tables.map((t) => t.code).join(", ")} освободятся` : `Стол ${tables[0].code} освободится`, kind: "keep" as const }]
            : []),
          ...(guest ? [{ text: shownConfirm === "cancel" ? "Отмена попадёт в историю гостя" : "Неявка попадёт в историю гостя", kind: "info" as const }] : []),
          { text: "Ошиблись — нажмите «Отменить» в уведомлении сразу после этого", kind: "info" as const },
        ]}
        restriction={day.canCancel ? undefined : "Нет права отменять резервы. Попросите управляющего"}
        busy={confirmBusy}
        error={confirmError}
        onConfirm={() => confirm && void closeBooking(confirm)}
      >
        <Field label="Причина">
          {(control) => (
            <Textarea
              {...control}
              rows={2}
              maxLength={500}
              placeholder="Необязательно"
              value={frozen ? frozen.reason ?? "" : reason}
              disabled={!day.canCancel || confirmBusy || !!frozen}
              onChange={(e) => setReason(e.target.value)}
            />
          )}
        </Field>
      </ConfirmDialog>
    </>
  );
}

/**
 * Окно «Закрыть стол» прошедшего дня (`ConfirmDialog`, DS «Правила подтверждений»):
 * одно поле «Ушли в» и одна кнопка. Варианты — от прихода до «сейчас»
 * (`departureWindow`), по умолчанию конец резерва; у прихода и конца резерва в
 * списке подписи «пришли» / «конец резерва» — отдельной строкой их не повторяем.
 * Период стола от этого времени считает база по общему правилу.
 */
function DepartureDialog({
  open,
  onOpenChange,
  tables,
  window: w,
  value,
  onChange,
  pending,
  error,
  onClose,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tables: HallTable[];
  window: DepartureWindow | null;
  value: number | null;
  onChange: (min: number) => void;
  pending: boolean;
  error: string | null;
  onClose: (min: number) => void;
}) {
  const codes = tables.map((t) => t.code).join(", ");
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      tone="default"
      icon={DoorOpen}
      title={tables.length > 1 ? `Закрыть столы ${codes}?` : tables.length === 1 ? `Закрыть стол ${codes}?` : "Закрыть стол?"}
      description="Укажите, когда ушли гости: с этого времени стол свободен."
      confirmLabel="Закрыть стол"
      busy={pending}
      confirmDisabled={value === null}
      error={error}
      onConfirm={() => value !== null && onClose(value)}
    >
      {w && (
        <TimeCombobox
          label="Ушли в"
          value={value}
          onChange={onChange}
          options={w.options}
          parse={w.parse}
          format={formatClock}
          placeholder="Например, 0130"
          inputMode="numeric"
        />
      )}
    </ConfirmDialog>
  );
}

/** Окно «Продлить»: +30 мин, +1 ч или своя продолжительность брони. */
function ExtendForm({
  r,
  nowMin,
  custom,
  onCustom,
  pending,
  error,
  nextText,
  deposit,
  onExtend,
}: {
  r: HallDayReservation;
  /** «Сейчас» (сегодня): засидевшимся продлевают от него. */
  nowMin: number | null;
  custom: number | null;
  onCustom: (min: number) => void;
  /** Продолжительность, которая сейчас записывается. */
  pending: number | null;
  error: string | null;
  nextText: string;
  deposit: boolean;
  onExtend: (durationMin: number) => void;
}) {
  const quick = extendOptions(r, nowMin);
  const end = r.startMin + r.durationMin;
  // Своя продолжительность — длиннее нынешней и с концом не в прошлом.
  const min = extendBase(r, nowMin) - r.startMin;
  const options = durationOptions(r.startMin).filter((o) => o.value > min);
  const customOk = custom !== null && custom > min && custom <= MAX_DURATION_MIN;
  return (
    <div className="flex flex-col gap-3">
      <div>
        <p className="text-sm font-semibold">Продлить резерв</p>
        <p className="text-[13px] text-muted-foreground">
          {min > r.durationMin ? `Время вышло в ${formatClock(end)}` : `Сейчас до ${formatClock(end)}`} · {nextText}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {quick.map((o) => (
          <Button
            key={o.label}
            variant="outline"
            disabled={pending !== null}
            status={pending === o.durationMin ? "pending" : undefined}
            onClick={() => onExtend(o.durationMin)}
          >
            {o.label}
            <span className="text-muted-foreground tabular-nums">до {formatClock(r.startMin + o.durationMin)}</span>
          </Button>
        ))}
      </div>
      <TimeCombobox
        label="Своя продолжительность"
        value={custom}
        onChange={onCustom}
        options={options}
        parse={(text) => {
          const m = parseDuration(text);
          return m !== null && m > min ? m : null;
        }}
        format={formatDuration}
        placeholder="Например, 4,5"
        inputMode="decimal"
        suffix={custom !== null ? `до ${formatClock(r.startMin + custom)}` : undefined}
      />
      {deposit && <p className="text-xs text-muted-foreground">Депозит за VIP-стол пересчитается по новому времени</p>}
      {error && (
        <p role="alert" className="rounded-lg bg-destructive/10 p-2.5 text-[13px] text-destructive">
          {error}
        </p>
      )}
      <Button
        disabled={!customOk || pending !== null}
        status={custom !== null && pending === custom ? "pending" : undefined}
        onClick={() => custom !== null && onExtend(custom)}
      >
        {customOk ? `Продлить до ${formatClock(r.startMin + custom)}` : "Продлить"}
      </Button>
    </div>
  );
}
