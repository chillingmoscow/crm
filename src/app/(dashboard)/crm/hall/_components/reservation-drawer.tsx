"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useExitValue } from "@/hooks/use-exit-value";
import Link from "next/link";
import {
  Armchair, Ban, Cake, Car, Check, ChevronRight, Clock, Crown, Flame, Gem, MessageSquare, Quote, ScanFace, SquareParking, UserX,
} from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { useDiscardGuard } from "@/components/shared/discard-changes-dialog";
import { formatRub } from "@/components/shared/money";
import { TimeCombobox } from "@/components/shared/time-combobox";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DrawerSection, DrawerStatus, DrawerSummary, DrawerSummaryItem } from "@/components/ui/drawer-blocks";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { Field } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StatusBadge } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/lib/actions/error-text";
import { formatPhoneDisplay } from "@/lib/format/phone";
import { pluralRu } from "@/lib/format/plural";
import { contactValid, dayLabel, durationOptions, guestInput, type BookingGuest } from "@/lib/hall/booking";
import type { HallDayReservation, HallGuest } from "@/lib/hall/map";
import {
  departureWindow, extendBase, extendOptions, MAX_DURATION_MIN, nextOnTables, PREF_LABEL, seatedSummary, type DepartureWindow,
} from "@/lib/hall/mini-card";
import { passPlates, passText, showPassReminder } from "@/lib/hall/pass";
import { reservationBadge } from "@/lib/hall/reservations";
import { dayMinutesToIso, formatClock, formatDuration, parseDuration, toDayMinutes } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { cn } from "@/lib/utils";
import { BookingStepGuest } from "./booking-step-guest";
import { reservationCommand } from "./hall-actions";
import { useHall, type ReservationIntent } from "./hall-context";
import { LateArrivalDialog } from "./late-arrival-dialog";
import { useReservationEdit, useReservationMove, type PanelParts } from "./reservation-edit";
import { CHANNEL } from "./reservations-view";
import { firstName, GuestAvatar, guestCount, NO_GUEST } from "./table-card";
import { usePassMark } from "./use-pass-mark";
import { UNDO_TOAST_MS, useReservationActions, useWideScreen } from "./use-reservation-actions";

/**
 * Мини-карточка брони — панель «Просмотр» (DS «Боковая панель», тип Б;
 * прототип `hostess-floor.html`). Открывается по брони, выбранной в «Столах»,
 * «Резервах» или «Таймлайне» (`selectReservation`).
 *
 * Шапка: гость, статус, телефон и группа, «Карточка гостя ›». Сводка: сидят
 * (таймер и полоска срока) или время, стол, депозит, откуда, машины, пропуск
 * на парковку (за 10 минут до резерва с машинами — галочка «Пропуск заказан»),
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

type Mode = "view" | "edit" | "move";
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
  const shownMode: Mode = canAct ? mode : "view";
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
  const { arriving, arrive, lateAsk, finish, undo, requestFor, forget } = useReservationActions();

  const tables = r.tableIds.map((id) => day.tables.find((t) => t.id === id)).filter((t): t is HallTable => !!t);
  const guest = r.guest;
  const badge = reservationBadge(r, day.reservations, nowMin, isToday, isPast);
  const name = guest?.name ?? NO_GUEST;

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
    } else if (intent === "move" && canAct && r.state === "seated") {
      move.begin();
      setMode("move");
    } else if (intent === "extend" && canAct && r.state === "seated") {
      setCustom(null);
      setExtendError(null);
      setExtendOpen(true);
    } else if ((intent === "cancel" || intent === "no_show") && (canAct || pastAct) && r.state === "booked") {
      openConfirm(intent);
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
        <Popover
          open={departOpen}
          onOpenChange={(o) => {
            if (arriving.has(r.id)) return;
            setDepartOpen(o);
            if (o) {
              setDepartMin(departure.initial);
              setDepartError(null);
            }
          }}
        >
          <PopoverTrigger asChild>
            <Button disabled={busy}>Закрыть стол</Button>
          </PopoverTrigger>
          <PopoverContent
            side="top"
            align="end"
            sideOffset={8}
            className="w-80 p-4"
            onEscapeKeyDown={(e) => {
              // Esc закрыл раскрытый список «Ушли в» — окно остаётся.
              const target = e.target instanceof Element ? e.target : null;
              if (target?.closest('[role="combobox"][aria-expanded="true"]')) e.preventDefault();
            }}
          >
            <DepartureForm
              r={r}
              window={departure}
              value={departMin}
              onChange={setDepartMin}
              pending={arriving.has(r.id)}
              error={departError}
              onClose={(min) => void closeAt(min)}
            />
          </PopoverContent>
        </Popover>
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
              nextText={nextBooking ? `дальше на ${nextBooking.tableIds.length > 1 ? "этих столах" : "этом столе"} резерв в ${formatClock(nextBooking.startMin)} · ${firstName(nextBooking.guest)}` : "дальше на этом столе броней нет"}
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

  const viewParts: PanelParts = {
    title: name,
    description: headerLine(r, day.canSeeDetails) || undefined,
    body: (
      <ViewBody
        r={r}
        tables={tables}
        error={error}
        attach={attachable ? { value: attach, onChange: setAttach } : null}
      />
    ),
    footer: viewFooter,
    dirty: false,
  };
  const parts = shownMode === "edit" ? edit.parts : shownMode === "move" ? move.parts : viewParts;
  const { guard, dialog } = useDiscardGuard(shownMode === "edit" && edit.parts.dirty, "Изменения резерва не сохранятся.");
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
        titleLeading={shownMode === "view" ? <GuestAvatar guest={guest} /> : undefined}
        titleAccessory={shownMode === "view" ? <DrawerStatus label={badge.label} tone={badge.tone} /> : undefined}
        headerMeta={shownMode === "view" && guest && hall.canViewGuests ? <GuestLink id={guest.id} /> : undefined}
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
      <LateArrivalDialog ask={lateAsk} />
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

/** Подзаголовок шапки: телефон (с правом) и группа со скидкой; без гостя — нет (в заголовке «Гость без брони»). */
function headerLine(r: HallDayReservation, canSeeDetails: boolean): string {
  const g = r.guest;
  if (!g) return "";
  const parts: string[] = [];
  if (canSeeDetails && g.phone) parts.push(formatPhoneDisplay(g.phone));
  if (g.group) parts.push(g.discount ? `${g.group}, скидка ${g.discount}%` : g.group);
  return parts.join(" · ");
}

function GuestLink({ id }: { id: string }) {
  return (
    <Link
      href={`/crm/guests?guest=${id}`}
      className="group inline-flex items-center gap-0.5 rounded-sm text-[13px] font-medium text-brand outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      Карточка гостя
      <ChevronRight className="size-3.5 transition-transform duration-200 ease-[var(--ease-soft)] group-hover:translate-x-0.5" />
    </Link>
  );
}

function ViewBody({
  r,
  tables,
  error,
  attach,
}: {
  r: HallDayReservation;
  tables: HallTable[];
  error: string | null;
  /** Посадка без гостя, можно записать визит гостю: найденный (или новый) гость. */
  attach: { value: BookingGuest | null; onChange: (g: BookingGuest | null) => void } | null;
}) {
  const { day, nowMin, isToday, isPast, today } = useHall();
  const wide = useWideScreen();
  const passMark = usePassMark();
  const guest = r.guest;
  const details = day.canSeeDetails;
  const showPass = showPassReminder(r, nowMin, isToday);
  const passOrdered = passMark.ordered(r);
  // Галочка — с правом менять резервы и на широком экране, как остальные действия.
  const canPass = day.canManage && !isPast && wide;
  const cars = details ? (r.cars.length ? r.cars : guest?.cars ?? []) : [];
  const channel = CHANNEL[r.channel];
  const seatedNow = r.state === "seated" && isToday;
  const s = seatedNow ? seatedSummary(r, nowMin) : null;
  const dayText = isToday ? "" : `${dayLabel(day.businessDate, today)}, `;
  const wants = [r.wants.console ? "PlayStation" : null, r.wants.vip ? "VIP" : null].filter(Boolean).join(" · ");

  let timeLabel = "Время";
  let timeValue: ReactNode = `${dayText}${formatClock(r.startMin)}–${formatClock(r.startMin + r.durationMin)} · ${formatDuration(r.durationMin)}`;
  if (s) {
    timeLabel = "Сидят";
    timeValue = (
      <>
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-xl font-semibold leading-tight tracking-tight tabular-nums" aria-label={`Сидят ${s.elapsed}`}>{s.elapsed}</span>
          <span className={cn("text-[13px] tabular-nums text-muted-foreground", s.over && "font-medium text-destructive")}>{s.line}</span>
        </span>
        <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
          <span
            className={cn(
              "block h-full rounded-full transition-[width,background-color] duration-700 ease-[var(--ease-soft)]",
              s.tone === "normal" && "bg-foreground",
              s.tone === "warning" && "bg-amber-500",
              s.tone === "danger" && "bg-destructive",
            )}
            style={{ width: `${Math.round(s.progress * 100)}%` }}
          />
        </span>
      </>
    );
  } else if (r.arrivedMin !== null && (r.state === "seated" || r.state === "finished")) {
    timeLabel = r.state === "finished" ? "Были" : "Сидят";
    timeValue = `${dayText}${formatClock(r.arrivedMin)}–${formatClock(r.finishedMin ?? r.startMin + r.durationMin)}`;
  }

  return (
    <>
      {error && (
        <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-[13px] text-destructive">
          {error}
        </p>
      )}
      <DrawerSummary label="Резерв">
        <DrawerSummaryItem icon={<Clock />} label={timeLabel}>{timeValue}</DrawerSummaryItem>
        <DrawerSummaryItem icon={<Armchair />} label={tables.length > 1 ? "Столы" : "Стол"}>
          {tables.length ? `${tables.map((t) => `${t.code} · ${t.name}`).join(", ")} · ${guestCount(r.partySize)}` : guestCount(r.partySize)}
          {wants && <span className="block text-[13px] text-muted-foreground">Пожелания к столу: {wants}</span>}
        </DrawerSummaryItem>
        {r.deposit && (
          <DrawerSummaryItem icon={<Crown />} label="Депозит">
            {r.deposit.final === r.deposit.calculated ? (
              <span className="tabular-nums">{formatRub(r.deposit.final)}</span>
            ) : (
              <>
                <span className="tabular-nums">
                  {r.deposit.final === 0 ? "Без депозита" : formatRub(r.deposit.final)}
                  <span className="text-muted-foreground"> · расчёт {formatRub(r.deposit.calculated)}</span>
                </span>
                {(r.deposit.reason || r.deposit.changedBy) && (
                  <span className="block text-[13px] text-muted-foreground">
                    {[r.deposit.reason, r.deposit.changedBy].filter(Boolean).join(" · ")}
                  </span>
                )}
              </>
            )}
          </DrawerSummaryItem>
        )}
        <DrawerSummaryItem icon={channel.icon} label="Откуда">{channel.label}</DrawerSummaryItem>
        {cars.length > 0 && (
          <DrawerSummaryItem icon={<Car />} label={cars.length > 1 ? "Автомобили" : "Автомобиль"}>
            <span className="tabular-nums tracking-wide">{cars.join(", ")}</span>
          </DrawerSummaryItem>
        )}
        {showPass && (
          <DrawerSummaryItem icon={<SquareParking />} label="Пропуск">
            {canPass ? (
              <label className="flex cursor-pointer items-center gap-2">
                <Checkbox
                  checked={passOrdered}
                  disabled={passMark.busy(r)}
                  onCheckedChange={(v) => void passMark.toggle(r, v === true)}
                />
                <span className={cn(!passOrdered && "font-medium text-amber-700 dark:text-amber-400")}>
                  {passOrdered ? "Пропуск заказан" : passText(passPlates(r), false)}
                </span>
              </label>
            ) : (
              <span className={cn(!passOrdered && "font-medium text-amber-700 dark:text-amber-400")}>
                {passText(passPlates(r), passOrdered)}
              </span>
            )}
            {r.pass && passOrdered && (
              <span className="block text-[13px] text-muted-foreground">
                {[r.pass.by, formatClock(toDayMinutes(r.pass.orderedAt, day.businessDate, day.timezone))].filter(Boolean).join(" · ")}
              </span>
            )}
          </DrawerSummaryItem>
        )}
        {r.wishes && <DrawerSummaryItem icon={<MessageSquare />} label="Пожелания">{r.wishes}</DrawerSummaryItem>}
        {r.hookah?.prepare && (
          <DrawerSummaryItem icon={<Flame />} label="Кальян к приходу">{r.hookah.mix ?? "На выбор мастера"}</DrawerSummaryItem>
        )}
      </DrawerSummary>

      {guest && <GuestChips guest={guest} />}
      {guest && <WhatToKnow guest={guest} tables={day.tables} />}
      {guest && hasHistory(guest) && <HistoryStrip guest={guest} />}
      {attach && (
        <BookingStepGuest
          title="Кто это"
          hint="Найдите гостя по телефону, чтобы визит попал в его историю. Нет в базе — заведите нового"
          autoFocus={false}
          value={attach.value}
          onChange={attach.onChange}
          onContinue={() => {}}
          tables={day.tables}
        />
      )}
    </>
  );
}

const hasHistory = (g: HallGuest) => g.stats.visits + g.stats.noshow + g.stats.cancel > 0;

/** Метки гостя: постоянный, Face ID, часто опаздывает, день рождения. */
function GuestChips({ guest }: { guest: HallGuest }) {
  const chips: ReactNode[] = [];
  if (guest.flags.regular) chips.push(<StatusBadge key="regular" tone="accent" icon={<Gem />}>Постоянный</StatusBadge>);
  if (guest.flags.faceId) chips.push(<StatusBadge key="face" tone="success" icon={<ScanFace />}>Face ID</StatusBadge>);
  if (guest.flags.oftenLate) chips.push(<StatusBadge key="late" tone="warning" icon={<Clock />}>Часто опаздывает</StatusBadge>);
  if (guest.flags.birthdayToday) chips.push(<StatusBadge key="bday" tone="info" icon={<Cake />}>День рождения сегодня</StatusBadge>);
  if (!chips.length) return null;
  return <div className="-mt-1 flex flex-wrap gap-2">{chips}</div>;
}

function TagChip({ children }: { children: ReactNode }) {
  return <span className="inline-flex h-6 items-center rounded-md bg-muted px-2 text-[13px]">{children}</span>;
}

/** «Что важно знать»: заметка команды и анкета метками, любимые столы. */
function WhatToKnow({ guest, tables }: { guest: HallGuest; tables: HallTable[] }) {
  const fav = guest.favTableIds.map((id) => tables.find((t) => t.id === id)).filter((t): t is HallTable => !!t);
  if (!guest.note && guest.prefs.length === 0 && fav.length === 0) return null;
  const rows = [
    ...guest.prefs.map((p) => ({ key: p.kind, label: PREF_LABEL[p.kind], values: p.values })),
    ...(fav.length ? [{ key: "fav", label: "Любит сидеть", values: fav.map((t) => `${t.code} · ${t.name}`) }] : []),
  ];
  return (
    <DrawerSection title="Что важно знать">
      {guest.note && (
        <blockquote className="flex items-start gap-2.5 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm">
          <Quote className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 whitespace-pre-wrap break-words">{guest.note}</span>
        </blockquote>
      )}
      {rows.length > 0 && (
        <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-2.5">
          {rows.map((row) => (
            <div key={row.key} className="contents">
              <dt className="pt-0.5 text-[13px] text-muted-foreground">{row.label}</dt>
              <dd className="flex min-w-0 flex-wrap gap-1.5">
                {row.values.map((v) => <TagChip key={v}>{v}</TagChip>)}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </DrawerSection>
  );
}

/** «История» — одна полоса: визиты, опоздания (~ среднее), неявки, отмены. */
function HistoryStrip({ guest }: { guest: HallGuest }) {
  const { visits, late, avgLate, noshow, cancel } = guest.stats;
  const cells = [
    { key: "visits", value: visits, label: pluralRu(visits, "визит", "визита", "визитов"), warn: false },
    {
      key: "late", value: late,
      label: pluralRu(late, "опоздание", "опоздания", "опозданий"),
      // Среднее — своей строкой: в четверти панели «опоздания, ~14 мин» не помещается.
      sub: avgLate ? `~${Math.round(avgLate)} мин` : undefined,
      warn: guest.flags.oftenLate,
    },
    { key: "noshow", value: noshow, label: pluralRu(noshow, "неявка", "неявки", "неявок"), warn: noshow > 0 },
    { key: "cancel", value: cancel, label: pluralRu(cancel, "отмена", "отмены", "отмен"), warn: false },
  ];
  return (
    <DrawerSection title="История">
      <dl className="grid grid-cols-4 divide-x rounded-lg border">
        {cells.map((c) => (
          <div key={c.key} className="flex min-w-0 flex-col gap-0.5 px-3 py-2.5">
            <dt className="sr-only">{c.label}</dt>
            <dd className={cn("text-xl font-semibold leading-tight tracking-tight tabular-nums", c.warn && "text-amber-700 dark:text-amber-400")}>
              {c.value}
            </dd>
            <dd aria-hidden className="text-xs leading-snug text-muted-foreground">{c.label}</dd>
            {"sub" in c && c.sub && <dd className="text-xs leading-snug tabular-nums text-muted-foreground">{c.sub}</dd>}
          </div>
        ))}
      </dl>
    </DrawerSection>
  );
}

/**
 * Окно «Закрыть стол» прошедшего дня: когда ушли гости — от прихода до
 * «сейчас» (`departureWindow`), по умолчанию конец брони. Период стола от
 * этого времени считает база по общему правилу.
 */
function DepartureForm({
  r,
  window: w,
  value,
  onChange,
  pending,
  error,
  onClose,
}: {
  r: HallDayReservation;
  window: DepartureWindow;
  value: number | null;
  onChange: (min: number) => void;
  pending: boolean;
  error: string | null;
  onClose: (min: number) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div>
        <p className="text-sm font-semibold">Когда ушли гости</p>
        <p className="text-[13px] text-muted-foreground">
          Пришли в {formatClock(r.arrivedMin ?? r.startMin)} · резерв до {formatClock(r.startMin + r.durationMin)}
        </p>
      </div>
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
      {error && (
        <p role="alert" className="rounded-lg bg-destructive/10 p-2.5 text-[13px] text-destructive">
          {error}
        </p>
      )}
      <Button disabled={value === null} status={pending ? "pending" : undefined} onClick={() => value !== null && onClose(value)}>
        {value !== null ? `Закрыть стол · ушли в ${formatClock(value)}` : "Закрыть стол"}
      </Button>
    </div>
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
