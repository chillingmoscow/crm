"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { GuestNoteComposer, GuestNotesFeed } from "@/components/crm/guest-notes";
import {
  Ban, Cake, Car, CalendarPlus, CircleCheck, Clock, Crown, Flame, Gem, HandCoins, MessageSquare, Pencil, ArrowLeftRight,
  ScanFace, SquareParking, Undo2, UserCheck, UserX, Armchair, type LucideIcon,
  Receipt, ReceiptText,
} from "lucide-react";
import { PersonAvatar } from "@/components/people/person-avatar";
import { formatRub } from "@/components/shared/money";
import { Button } from "@/components/ui/button";
import {
  DrawerSection, DrawerSummary, DrawerSummaryItem, DrawerTimeline, DrawerTimelineItem,
} from "@/components/ui/drawer-blocks";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { errorText } from "@/lib/actions/error-text";
import { unwrapAction } from "@/lib/actions/result";
import { formatDayMonthTime } from "@/lib/format/date";
import { formatPhoneDisplay } from "@/lib/format/phone";
import { dayLabel, type BookingGuest } from "@/lib/hall/booking";
import { isEvent, type EventTerms } from "@/lib/hall/event";
import type { ReservationHistoryCursor, ReservationHistoryItem } from "@/lib/hall/history";
import type { GuestNote } from "@/lib/guests/types";
import { checksText, partyText } from "@/lib/hall/cash-seating";
import { cashierText } from "@/lib/hall/open-orders";
import { hallGuestStatus, type HallDayReservation, type HallGuest } from "@/lib/hall/map";
import { GuestStatusBadge } from "@/components/crm/guest-status-badge";
import { seatedSummary } from "@/lib/hall/mini-card";
import { hookahMixText } from "@/lib/hall/hookah";
import { passStamp, showPassReminder } from "@/lib/hall/pass";
import { formatClock, formatDuration } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { cn } from "@/lib/utils";
import { BookingStepGuest } from "./booking-step-guest";
import { GuestFacts } from "./guest-facts";
import { currentVisitNumber, visitOrdinalText } from "@/lib/hall/visit-number";
import { guestCardActions, loadGuestNotes, loadGuestPortrait, loadReservationHistory } from "./hall-actions";
import { CashFilled } from "./cash-filled";
import { CashGuests } from "./cash-guests";
import { useHall } from "./hall-context";
import { CHANNEL } from "./reservations-view";
import { GuestAvatar, GuestBriefLine, PassBox } from "./table-card";
import { useGuestPrefetch } from "./use-guest-prefetch";
import { useHookahMark } from "./use-hookah-mark";
import { usePassMark } from "./use-pass-mark";
import { useWideScreen } from "./use-reservation-actions";

/**
 * Просмотр резерва в боковой панели — вокруг стола (выбор владельца 30.11.2026):
 * шапка — стол, статус и время (`useReservationHeader`); под ней вкладки
 * «Резерв» и «История». «Резерв» — сверху сводка резерва (приход, до скольки,
 * продолжительность, стол и гости, депозит, откуда, автомобили, пропуск на парковку,
 * пожелания, кальян),
 * ниже блок «Гость» (аватар, имя → полная карточка гостя, телефон и группа,
 * метки, «Что важно знать», визиты); у посадки без гостя там же — поиск гостя.
 * «История» — журнал резерва: кто создал, перенёс, пересадил, продлил, закрыл.
 */

/** «Стол 1 · Доски», «Столы 1, 2 и 3», без стола — «Без стола». */
export function tablesTitle(tables: HallTable[]): string {
  if (tables.length === 0) return "Без стола";
  if (tables.length === 1) return `Стол ${tables[0].code} · ${tables[0].name}`;
  const codes = tables.map((t) => t.code);
  return `Столы ${codes.slice(0, -1).join(", ")} и ${codes.at(-1)}`;
}

/**
 * Шапка панели: стол — заголовком, под ним время резерва; у сидящих сегодня — таймер
 * («Сидят 2:06 из 3:00 · пришли в 22:30»). Полоски срока в шапке нет: она сливалась
 * с подчёркиванием вкладки «Резерв» сразу под шапкой.
 */
export function useReservationHeader(r: HallDayReservation, tables: HallTable[]): {
  title: string;
  description: string;
} {
  const { day, nowMin, isToday, today } = useHall();
  const dayText = isToday ? "" : `${dayLabel(day.businessDate, today)}, `;
  const s = r.state === "seated" && isToday ? seatedSummary(r, nowMin) : null;
  let description = `${dayText}${formatClock(r.startMin)}–${formatClock(r.startMin + r.durationMin)} · ${formatDuration(r.durationMin)}`;
  if (s) description = `Сидят ${s.elapsed} ${s.line}`;
  else if (r.arrivedMin !== null && (r.state === "seated" || r.state === "finished")) {
    description = `${r.state === "finished" ? "Были" : "Сидят"} ${dayText}${formatClock(r.arrivedMin)}–${formatClock(r.finishedMin ?? r.startMin + r.durationMin)}`;
  }
  return { title: tablesTitle(tables), description };
}

type ViewProps = {
  r: HallDayReservation;
  error: string | null;
  /** Посадка без гостя, можно записать визит гостю: найденный (или новый) гость. */
  attach: { value: BookingGuest | null; onChange: (g: BookingGuest | null) => void } | null;
  /** Открыть полную карточку гостя в этой же панели. */
  onOpenGuest: (g: GuestRef) => void;
};

/** Чего хватает, чтобы открыть карточку гостя: у сидящих вместе известны только имя и id. */
export type GuestRef = Pick<HallGuest, "id" | "name"> & Partial<Pick<HallGuest, "photoUrl" | "group" | "discount">>;

export function ReservationViewBody({ r, error, attach, onOpenGuest }: ViewProps) {
  const { day } = useHall();
  const guest = r.guest;
  const [tab, setTab] = useState("reservation");
  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList className="grid w-full grid-cols-2">
        <TabsTrigger value="reservation">Резерв</TabsTrigger>
        <TabsTrigger value="history">История</TabsTrigger>
      </TabsList>
      <TabsContent value="reservation" className="mt-5 flex flex-col gap-5">
        {error && (
          <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-[13px] text-destructive">
            {error}
          </p>
        )}
        <ReservationSummary r={r} />
        {r.cashResolved && <CashFilled r={r} />}
        <CashGuests r={r} />
        {guest ? (
          <>
            <DrawerSection title="Гость">
              <GuestBlock guest={guest} r={r} onOpenGuest={onOpenGuest} />
              {r.companions.length > 0 && <Companions people={r.companions} onOpenGuest={onOpenGuest} />}
            </DrawerSection>
            <GuestFacts guest={guest} reservationId={r.id} />
            {day.canSeeDetails && <ReservationNotes r={r} guestId={guest.id} />}
          </>
        ) : attach ? (
          // Посадка без гостя: в «Госте» сразу поиск — найти гостя или завести нового.
          <BookingStepGuest
            title="Гость"
            hint="Найдите гостя по имени или телефону, чтобы визит попал в его историю. Нет в базе — заведите нового"
            autoFocus={false}
            value={attach.value}
            onChange={attach.onChange}
            onContinue={() => {}}
          />
        ) : (
          <DrawerSection title="Гость">
            <div className="flex items-center gap-3">
              <GuestAvatar guest={null} />
              <span className="text-sm text-muted-foreground">Гостя не записали</span>
            </div>
          </DrawerSection>
        )}
      </TabsContent>
      <TabsContent value="history" className="mt-5">
        <ReservationHistory r={r} />
      </TabsContent>
    </Tabs>
  );
}

/** Гость резерва: аватар (фото по наведению), имя — в полную карточку гостя, телефон и группа, метки. */
/** Остальные за этим столом — по именам под главным гостем; нажатие открывает карточку. */
function Companions({ people, onOpenGuest }: { people: HallDayReservation["companions"]; onOpenGuest: (g: GuestRef) => void }) {
  const { canViewGuests } = useHall();
  return (
    <div className="rounded-lg border p-3">
      <p className="mb-2 text-xs text-muted-foreground">Вместе с гостем</p>
      <ul className="flex flex-col gap-2">
        {people.map((p) => (
          <li key={p.id} className="flex items-center gap-3">
            <PersonAvatar name={p.name} size="sm" interactive={false} />
            {canViewGuests ? (
              <button
                type="button"
                data-tip="Открыть карточку гостя"
                className="min-w-0 break-words rounded-sm text-left text-sm outline-none transition-colors duration-200 hover:text-brand focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => onOpenGuest(p)}
              >
                {p.name}
              </button>
            ) : (
              <span className="min-w-0 break-words text-sm">{p.name}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function GuestBlock({ guest: g, r, onOpenGuest }: { guest: HallGuest; r: HallDayReservation; onOpenGuest: (g: GuestRef) => void }) {
  const { day, canViewGuests } = useHall();
  const prefetch = useGuestPrefetch(g.id);
  const line = headerLine(r, day.canSeeDetails);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <GuestAvatar guest={g} />
        <div className="min-w-0">
          {canViewGuests ? (
            <button
              type="button"
              data-tip="Открыть карточку гостя"
              className="max-w-full break-words rounded-sm text-left text-base font-semibold outline-none transition-colors duration-200 hover:text-brand focus-visible:text-brand focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => onOpenGuest(g)}
              {...prefetch}
            >
              {g.name}
            </button>
          ) : (
            <p className="break-words text-base font-semibold">{g.name}</p>
          )}
          {line && <p className="break-words text-[13px] text-muted-foreground">{line}</p>}
          {/* Любимые столы — ниже, в «Что важно знать». */}
          <GuestBriefLine guest={g} favourites={false} className="text-[13px]" />
        </div>
      </div>
      <GuestChips guest={g} />
    </div>
  );
}

/** «Депозит 30 000 ₽ · предоплата 10 000 ₽ · Банкет» («Без депозита» при 0); пустые «Условия» — null. */
function termsText(t: EventTerms | null): string | null {
  if (!t) return null;
  const parts = [
    // 0 — без депозита (как у депозита VIP), а не «депозит 0 ₽».
    t.deposit === null ? null : t.deposit === 0 ? "без депозита" : `депозит ${formatRub(t.deposit)}`,
    t.prepayment !== null ? `предоплата ${formatRub(t.prepayment)}` : null,
    t.note,
  ].filter(Boolean).join(" · ");
  return parts ? parts.charAt(0).toUpperCase() + parts.slice(1) : null;
}

/** Номер визита за вечер не меняется: открыли карточку снова — второй раз не спрашиваем. */
const visitNumbers = new Map<string, number>();

/**
 * Какой это визит гостя («седьмой визит») — у тех, кто сидит сегодня, с правом на базу гостей.
 * Не прочитали или номер не определить точно — null: лучше промолчать, чем ошибиться.
 */
function useVisitNumber(r: HallDayReservation): number | null {
  const { day, venueId, isToday, canViewGuests } = useHall();
  const guestId = isToday && r.state === "seated" && !r.carriedFrom && canViewGuests ? r.guest?.id ?? null : null;
  const key = `${r.id}:${guestId}`;
  const [loaded, setLoaded] = useState<{ key: string; n: number } | null>(null);
  useEffect(() => {
    if (!guestId || visitNumbers.has(key)) return;
    let live = true;
    loadGuestPortrait(venueId, guestId)
      .then((res) => {
        const n = res.ok ? currentVisitNumber(res.data, day.businessDate) : null;
        if (n === null) return;
        visitNumbers.set(key, n);
        if (live) setLoaded({ key, n });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
    // Ревизия: «Пришли» видно на экране раньше, чем записано в базу, — после записи спросить ещё раз.
  }, [key, guestId, venueId, day.businessDate, r.revision]);
  if (!guestId) return null;
  return visitNumbers.get(key) ?? (loaded?.key === key ? loaded.n : null);
}

/**
 * Сводка резерва: время (у ждущих «22:30–01:30», у сидящих «пришли в 00:24 · до 03:49»),
 * продолжительность, стол и гости с пожеланиями к столу, депозит, откуда, автомобили,
 * пожелания, кальян к приходу.
 */
function ReservationSummary({ r }: { r: HallDayReservation }) {
  const { day, isToday, today, cashier } = useHall();
  const guest = r.guest;
  const visit = useVisitNumber(r);
  const tables = r.tableIds.map((id) => day.tables.find((t) => t.id === id)).filter((t): t is HallTable => !!t);
  const cars = day.canSeeDetails ? (r.cars.length ? r.cars : guest?.cars ?? []) : [];
  // Посадку без резерва записала касса — «Откуда: Касса».
  const channel = r.cash?.kind === "walk_in" ? { label: "Касса", icon: <ReceiptText /> } : CHANNEL[r.channel];
  // Открытые чеки столов — только пока резерв ждут или гости сидят сегодня.
  const checks = isToday && (r.state === "booked" || r.state === "seated")
    ? tables.flatMap((t) => {
      const o = cashier.get(t.id);
      if (!o) return [];
      const text = r.state === "seated" ? checksText(o.count, o.total) : cashierText(o, day.timezone);
      return [tables.length > 1 ? `Стол ${t.code}: ${text}` : text];
    })
    : [];
  const wants = [r.wants.console ? "PlayStation" : null, r.wants.vip ? "VIP" : null].filter(Boolean).join(" · ");
  const dayText = isToday ? "" : `${dayLabel(day.businessDate, today)}, `;
  // Время — всегда время резерва; когда пришли и ушли — своей строкой.
  const arrived = r.arrivedMin !== null && (r.state === "seated" || r.state === "finished")
    ? [
      `пришли в ${formatClock(r.arrivedMin)}`,
      visit !== null ? visitOrdinalText(visit) : null,
      r.cash?.kind === "arrival" ? "отмечено по кассе" : null,
      r.state === "finished" && r.finishedMin !== null ? `ушли в ${formatClock(r.finishedMin)}` : null,
      // Стол закрыл не человек, а конец рабочего дня: время ухода — оценка.
      r.state === "finished" && r.autoFinished ? "закрыт автоматически по закрытию заведения" : null,
    ].filter(Boolean).join(" · ")
    : null;
  // Мероприятие — резерв на 2+ стола; у одного стола записанные «Условия» не показываются.
  const event = isEvent(r);
  const termsLine = termsText(r.eventTerms);
  return (
    <DrawerSummary label="Резерв">
      <DrawerSummaryItem icon={<Clock />} label="Время резерва">
        <span className="tabular-nums">
          {dayText}{formatClock(r.startMin)}–{formatClock(r.startMin + r.durationMin)} · {formatDuration(r.durationMin)}
        </span>
      </DrawerSummaryItem>
      {arrived && (
        <DrawerSummaryItem icon={<UserCheck />} label={r.state === "finished" ? "Были" : "Сидят"}>
          <span className="tabular-nums">{arrived.charAt(0).toUpperCase() + arrived.slice(1)}</span>
        </DrawerSummaryItem>
      )}
      <DrawerSummaryItem icon={<Armchair />} label={tables.length > 1 ? "Столы" : "Стол"}>
        {tables.length ? `${tables.map((t) => `${t.code} · ${t.name}`).join(", ")} · ${partyText(r)}` : partyText(r)}
        {wants && <span className="block text-[13px] text-muted-foreground">Пожелания к столу: {wants}</span>}
      </DrawerSummaryItem>
      {checks.length > 0 && (
        <DrawerSummaryItem icon={<ReceiptText />} label="На кассе">
          {checks.map((line) => <span key={line} className="block tabular-nums">{line}</span>)}
        </DrawerSummaryItem>
      )}
      {event && termsLine && (
        <DrawerSummaryItem icon={<HandCoins />} label="Условия">{termsLine}</DrawerSummaryItem>
      )}
      {/* У мероприятия автодепозита VIP нет: депозит — в «Условиях». */}
      {!event && r.deposit && (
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
      <PassItem r={r} />
      {r.wishes && <DrawerSummaryItem icon={<MessageSquare />} label="Пожелания">{r.wishes}</DrawerSummaryItem>}
      <HookahItem r={r} />
    </DrawerSummary>
  );
}

/**
 * Заметки сотрудников о госте в карточке резерва: новая заметка привязывается к этому
 * визиту, лента — все заметки гостя (новые сверху). Читается и перечитывается своим
 * действием после записи, без опоры на revalidatePath.
 */
function ReservationNotes({ r, guestId }: { r: HallDayReservation; guestId: string }) {
  const { day, venueId } = useHall();
  const [notes, setNotes] = useState<GuestNote[] | null>(null);
  const reload = useCallback(async () => {
    try {
      setNotes(unwrapAction(await loadGuestNotes(venueId, guestId)));
    } catch {
      setNotes((old) => old ?? []);
    }
  }, [venueId, guestId]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return (
    <DrawerSection title="Заметки сотрудников">
      {day.canManage && (
        <GuestNoteComposer
          placeholder="Заметка о визите: как вели себя гости, что важно знать в следующий раз"
          onSubmit={async (body, id) => {
            try {
              unwrapAction(await guestCardActions.guestNoteCommand({ venue: venueId, action: "add", id, guest: guestId, reservation: r.id, body }));
              await reload();
              return true;
            } catch (e) {
              toast.error(errorText(e, "Не удалось сохранить заметку"));
              return false;
            }
          }}
        />
      )}
      {notes === null ? (
        <Skeleton className="h-12 w-full" />
      ) : (
        <GuestNotesFeed
          notes={notes}
          empty={day.canManage ? undefined : "Заметок пока нет"}
          onDelete={async (n) => {
            try {
              unwrapAction(await guestCardActions.guestNoteCommand({ venue: venueId, action: "delete", id: n.id, guest: guestId }));
              await reload();
            } catch (e) {
              toast.error(errorText(e, "Не удалось удалить заметку"));
            }
          }}
        />
      )}
    </DrawerSection>
  );
}

const HISTORY_ICON: Record<string, LucideIcon> = {
  created: CalendarPlus,
  updated: Pencil,
  seated: UserCheck,
  moved: ArrowLeftRight,
  extended: Clock,
  finished: CircleCheck,
  cancelled: Ban,
  no_show: UserX,
  cash_came: Receipt,
  cash_absent: Receipt,
  corrected: Pencil,
  reverted: Undo2,
};

/**
 * История резерва из журнала: кто создал, перенёс, пересадил, продлил, закрыл, отменил —
 * чтобы смена сама разобралась, кто принял резерв. Перечитывается при каждой новой
 * ревизии резерва (своё действие или изменение с другого устройства).
 */
/**
 * «Пропуск» в сводке: за 10 минут до резерва, в котором записан автомобиль, — галочка
 * «Пропуск заказан» (общая с карточкой стола: `usePassMark`). Номера — строкой
 * «Автомобиль» выше, здесь не повторяются; после отметки — «кто · когда» (с датой,
 * если не сегодня). Галочка — с правом менять резервы и на широком экране, иначе
 * только текст. Переход — как на карточке: штрих галочки, цвет, кроссфейд подписи.
 */
function PassItem({ r }: { r: HallDayReservation }) {
  const { day, nowMin, isToday, isPast } = useHall();
  const wide = useWideScreen();
  const passMark = usePassMark();
  if (!showPassReminder(r, nowMin, isToday)) return null;
  const on = passMark.ordered(r);
  const canToggle = day.canManage && !isPast && wide;
  const timing = on ? "duration-500 ease-[var(--ease-soft)]" : "duration-200 ease-in";
  const label = "col-start-1 row-start-1 justify-self-start whitespace-nowrap transition-[opacity,transform]";
  const body = (
    <>
      <PassBox on={on} size="md" />
      <span className="relative grid">
        <span aria-hidden={on} className={cn(label, timing, on ? "-translate-y-1.5 opacity-0" : "translate-y-0 opacity-100")}>
          Заказать пропуск
        </span>
        <span aria-hidden={!on} className={cn(label, timing, on ? "translate-y-0 opacity-100" : "translate-y-1.5 opacity-0")}>
          Пропуск заказан
        </span>
      </span>
    </>
  );
  const look = cn(
    "inline-flex items-center gap-2 font-medium transition-colors",
    timing,
    on ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400",
  );
  return (
    <DrawerSummaryItem icon={<SquareParking />} label="Пропуск">
      {canToggle ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={on}
          aria-label={on ? "Пропуск заказан — снять отметку" : "Отметить: пропуск заказан"}
          disabled={passMark.busy(r)}
          onClick={() => void passMark.toggle(r, !on)}
          className={cn(look, "rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-brand/30 disabled:cursor-default")}
        >
          {body}
        </button>
      ) : (
        <span className={look}>{body}</span>
      )}
      {r.pass && on && (
        <span className="block text-[13px] text-muted-foreground">{passStamp(r.pass, new Date(), day.timezone)}</span>
      )}
    </DrawerSummaryItem>
  );
}

/**
 * «Кальян к приходу» в сводке: что приготовить (старые резервы без него — «На выбор мастера»)
 * и, пока кальян не передан, галочка «Передан мастеру» — та же отметка, что на карточке стола
 * и «Передал(а)» на станции (`useHookahMark`); снимается, как пропуск. Галочка — сегодня, пока
 * резерв ждёт гостей или они сидят, с правом менять резервы и на широком экране.
 */
function HookahItem({ r }: { r: HallDayReservation }) {
  const { day, isToday, isPast } = useHall();
  const wide = useWideScreen();
  const hookahMark = useHookahMark();
  if (!r.hookah?.prepare) return null;
  const on = hookahMark.handed(r);
  // Отметку ставят и снимают сегодня, пока резерв ждёт гостей или они сидят.
  const active = isToday && (r.state === "booked" || r.state === "seated");
  const canToggle = active && day.canManage && !isPast && wide;
  const look = cn(
    "mt-1 inline-flex items-center gap-2 text-[13px] font-medium transition-colors",
    on ? "duration-500 ease-[var(--ease-soft)] text-emerald-700 dark:text-emerald-400" : "duration-200 ease-in text-amber-700 dark:text-amber-400",
  );
  const body = (
    <>
      <PassBox on={on} size="md" />
      {on ? "Передан мастеру" : "Передать мастеру"}
    </>
  );
  return (
    <DrawerSummaryItem icon={<Flame />} label="Кальян к приходу">
      <span className="break-words">{hookahMixText(r.hookah.mix)}</span>
      {(active || on) && (
        <span className="block">
          {canToggle ? (
            <button
              type="button"
              role="checkbox"
              aria-checked={on}
              aria-label={on ? "Кальян передан мастеру — снять отметку" : "Отметить: кальян передан мастеру"}
              disabled={hookahMark.busy(r)}
              onClick={() => void hookahMark.toggle(r, !on)}
              className={cn(look, "rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-brand/30 disabled:cursor-default")}
            >
              {body}
            </button>
          ) : (
            <span className={look}>{body}</span>
          )}
        </span>
      )}
    </DrawerSummaryItem>
  );
}

function ReservationHistory({ r }: { r: HallDayReservation }) {
  const { day } = useHall();
  const [items, setItems] = useState<ReservationHistoryItem[] | null>(null);
  const [more, setMore] = useState<ReservationHistoryCursor | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Новая ревизия резерва — история заново с первой порции; ответ старой порции не применяется.
  const generation = useRef(0);
  useEffect(() => {
    let live = true;
    generation.current += 1;
    setError(null);
    setMoreError(null);
    loadReservationHistory(r.id)
      .then((res) => {
        if (!live) return;
        const page = unwrapAction(res);
        setItems(page.items);
        setMore(page.more);
      })
      .catch((e: unknown) => {
        if (live) setError(errorText(e, "Не удалось загрузить историю резерва"));
      });
    return () => {
      live = false;
    };
  }, [r.id, r.revision, attempt]);

  const showMore = async () => {
    if (!more || loadingMore) return;
    const gen = generation.current;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = unwrapAction(await loadReservationHistory(r.id, more));
      if (gen !== generation.current) return;
      setItems((old) => {
        const seen = new Set((old ?? []).map((i) => i.id));
        return [...(old ?? []), ...page.items.filter((i) => !seen.has(i.id))];
      });
      setMore(page.more);
    } catch (e) {
      if (gen === generation.current) setMoreError(errorText(e, "Не удалось загрузить историю резерва"));
    } finally {
      setLoadingMore(false);
    }
  };

  if (error && !items) {
    return (
      <div className="flex flex-wrap items-center gap-3 text-[13px] text-muted-foreground">
        <span>{error}</span>
        <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>Повторить</Button>
      </div>
    );
  }
  if (!items) {
    return (
      <div role="status" aria-label="Загружаем историю резерва" className="space-y-3">
        {[0, 1].map((i) => (
          <div key={i} className="flex items-start gap-3">
            <Skeleton className="size-8 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-1/3" />
            </div>
          </div>
        ))}
      </div>
    );
  }
  if (items.length === 0) return <p className="text-[13px] text-muted-foreground">Изменений пока нет.</p>;
  const at = (iso: string) => formatDayMonthTime(iso, new Date(), day.timezone);
  return (
    <>
      <DrawerTimeline>
        {items.map((item, i) => {
          const Icon = HISTORY_ICON[item.verb] ?? Pencil;
          return (
            <DrawerTimelineItem
              key={item.id}
              last={i === items.length - 1}
              avatar={
                <span className="flex size-8 items-center justify-center rounded-full bg-muted text-muted-foreground" aria-hidden>
                  <Icon className="size-4" />
                </span>
              }
              title={item.text}
              meta={`${item.actor ?? "Автоматически"} · ${at(item.at)}`}
            >
              {item.lines.length > 0 && (
                <div className="space-y-0.5 text-xs text-muted-foreground">
                  {item.lines.map((line, k) => <p key={k}>{line}</p>)}
                </div>
              )}
            </DrawerTimelineItem>
          );
        })}
      </DrawerTimeline>
      {more && (
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-ml-2 text-muted-foreground"
            disabled={loadingMore}
            onClick={() => void showMore()}
          >
            {loadingMore ? "Загрузка…" : "Показать ещё"}
          </Button>
          {moreError && <span role="alert" className="text-[13px] text-destructive">{moreError}</span>}
        </div>
      )}
    </>
  );
}

/** Строка под именем гостя: телефон (с правом) и группа со скидкой. */
function headerLine(r: HallDayReservation, canSeeDetails: boolean): string {
  const g = r.guest;
  if (!g) return "";
  const parts: string[] = [];
  if (canSeeDetails && g.phone) parts.push(formatPhoneDisplay(g.phone));
  if (g.group) parts.push(g.discount ? `${g.group}, скидка ${g.discount}%` : g.group);
  return parts.join(" · ");
}

/** Метки гостя: статус (кроме «Активного» и «Разового»), постоянный, Face ID, часто опаздывает, день рождения. */
function GuestChips({ guest }: { guest: HallGuest }) {
  const chips: ReactNode[] = [];
  const status = hallGuestStatus(guest.stats);
  if (status) chips.push(<GuestStatusBadge key="status" status={status} />);
  if (guest.flags.regular) chips.push(<StatusBadge key="regular" tone="accent" icon={<Gem />}>Постоянный</StatusBadge>);
  if (guest.flags.faceId) chips.push(<StatusBadge key="face" tone="success" icon={<ScanFace />}>Face ID</StatusBadge>);
  if (guest.flags.oftenLate) chips.push(<StatusBadge key="late" tone="warning" icon={<Clock />}>Часто опаздывает</StatusBadge>);
  if (guest.flags.birthdayToday) chips.push(<StatusBadge key="bday" tone="info" icon={<Cake />}>День рождения сегодня</StatusBadge>);
  if (!chips.length) return null;
  return <div className="-mt-1 flex flex-wrap gap-2">{chips}</div>;
}
