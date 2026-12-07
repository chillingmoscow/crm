"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowRightLeft, Check, ChevronLeft } from "lucide-react";
import { toast } from "sonner";
import { useConfirm } from "@/components/shared/confirm-dialog";
import { useSameParty } from "./use-same-party";
import { Button } from "@/components/ui/button";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { errorText } from "@/lib/actions/error-text";
import { unwrapAction } from "@/lib/actions/result";
import { dayLabel, keepSelection, rankTables, selectionProblem, shiftDayMinutes, tablesLabel, type TablePair, type TableRanking } from "@/lib/hall/booking";
import { eventTermsInput, isEvent, MAX_PARTY_EVENT, MAX_PARTY_SINGLE, rebaseTerms, type EventTerms, type EventTermsDraft } from "@/lib/hall/event";
import { dayOccupancy, type HallDay, type HallDayReservation } from "@/lib/hall/map";
import {
  EDIT_FIELD_LABEL, editOccupancy, editPeriodFor, moveRanking, rebaseEdit, updateInput, type EditField, type EditValue,
} from "@/lib/hall/mini-card";
import { cashierSeatQuestion } from "@/lib/hall/open-orders";
import { seatWarning, sharedAt } from "@/lib/hall/shared-seat";
import { formatClock } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { WizardSteps } from "./booking-drawer";
import { CarsPicker, EMPTY_TERMS, EventTermsSection } from "./booking-step-details";
import { BookingStepTables, FooterNote, SelectionSummary, TablesFooter } from "./booking-step-tables";
import { BookingStepWhen, type WhenValue } from "./booking-step-when";
import { loadHallDay, reservationCommand } from "./hall-actions";
import { useHall } from "./hall-context";
import { firstName, guestCount, NO_GUEST, partyName } from "./table-card";
import { useRequestKeys } from "./use-reservation-actions";
import { takeRestoredDraft, useDeployDraft } from "@/lib/deploy/client";
import { RESTORED_TEXT } from "@/lib/deploy/failure";

/** Имя черновика «Изменить» (безопасная выкатка, src/lib/deploy/client.ts). */
export const EDIT_DRAFT_FORM = "hall.edit";

/** Черновик правки резерва: от какой версии брони, что введено и ключи запросов. */
export type EditDraft = {
  reservationId: string;
  base: { value: EditValue; revision: number };
  step: 1 | 2;
  when: WhenValue;
  tableIds: string[];
  cars: string[];
  addedCars: string[];
  carsToGuest: boolean;
  /** «Условия» мероприятия: как в резерве при открытии и как введены (черновик прошлой версии — без них). */
  termsBase?: EventTermsDraft;
  terms?: EventTermsDraft;
  keys: Record<string, string>;
};

/** Сумма «Условий» в поле: 30000 → «30 000». */
const amountText = (n: number | null) => (n === null ? "" : n.toLocaleString("ru-RU", { maximumFractionDigits: 2 }));

/** «Условия» резерва — в поля формы. */
function termsDraftOf(t: EventTerms | null): EventTermsDraft {
  return t ? { deposit: amountText(t.deposit), prepayment: amountText(t.prepayment), note: t.note ?? "" } : EMPTY_TERMS;
}

/** Только изменённые поля «Условий» для команды `terms`; null — неверная сумма. */
function termsChanges(base: EventTermsDraft, next: EventTermsDraft): Record<string, number | string | null> | null {
  const a = eventTermsInput(base);
  const b = eventTermsInput(next);
  if (!b) return null;
  const out: Record<string, number | string | null> = {};
  for (const k of ["deposit", "prepayment", "note"] as const) if (!a || a[k] !== b[k]) out[k] = b[k];
  return out;
}

/** Стол брони не годится под новое время или гостей: не среди подходящих и пар. */
function missedTable(ranking: TableRanking, ids: readonly string[], tables: readonly HallTable[]) {
  const ok = new Set([...ranking.fit.map((x) => x.table.id), ...ranking.pairs.flatMap((p) => p.tables.map((t) => t.id))]);
  // Мероприятие на нескольких столах проверяется по сумме мест, а не по столу.
  if (ids.length > 1) {
    const busy = ranking.unfit.find((u) => u.reason === "busy" && ids.includes(u.table.id));
    return busy ? { table: busy.table, row: busy } : null;
  }
  const id = ids.find((x) => !ok.has(x));
  if (!id) return null;
  const row = ranking.unfit.find((u) => u.table.id === id) ?? null;
  const table = row?.table ?? tables.find((t) => t.id === id) ?? null;
  return table ? { table, row } : null;
}

/**
 * Режимы мини-карточки брони, которые заменяют её содержимое в той же
 * панели (панель поверх панели не открывается): «Изменить» — шаги «Когда» и
 * «Стол» новой брони с текущими значениями, команда `update` (перенос — не
 * отмена: бронь та же); «Пересадить» — выбор стола, команда `move`.
 *
 * Хуки отдают части панели (`PanelParts`), панель `EditDrawer` одна — у
 * `ReservationDrawer`. Ключ запроса — по брони, её ревизии и введённому:
 * повтор после ошибки сети не меняет бронь дважды.
 */

export type PanelParts = {
  title: string;
  description?: string;
  headerBottom?: ReactNode;
  body: ReactNode;
  footer: ReactNode;
  /** Есть несохранённые правки: закрытие панели спрашивает. */
  dirty: boolean;
  /** Сменился шаг внутри режима: фокус уходит на первое поле нового шага. */
  stepKey?: string | number;
};

const EDIT_STEPS = ["Когда", "Стол"] as const;

function tablesOf(day: HallDay, ids: readonly string[]): HallTable[] {
  return ids.map((id) => day.tables.find((t) => t.id === id)).filter((t): t is HallTable => !!t);
}

function editValueOf(r: HallDayReservation, date: string): EditValue {
  return {
    date, startMin: r.startMin, durationMin: r.durationMin, partySize: r.partySize,
    tableIds: r.tableIds, console: r.wants.console !== null, vip: r.wants.vip,
  };
}

const fieldList = (fields: EditField[]) => {
  const names = fields.map((f) => EDIT_FIELD_LABEL[f]);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} и ${names.at(-1)}` : names[0];
};

/**
 * «Бронь изменили с другого устройства: время — как сейчас в брони; число гостей
 * изменили и там, оставлено ваше» — что подменилось живой бронью и где осталась правка хостес.
 */
function theirsText(taken: EditField[], kept: EditField[]): string {
  const parts: string[] = [];
  if (taken.length) parts.push(`${fieldList(taken)} — как сейчас в резерве`);
  if (kept.length) parts.push(`${fieldList(kept)} — изменили и там, оставлено ваше`);
  return parts.length
    ? `Резерв изменили с другого устройства: ${parts.join("; ")}. Проверьте и сохраните.`
    : "Резерв изменили с другого устройства. Ваши правки остались, проверьте и сохраните.";
}

/**
 * «Изменить»: время, продолжительность, гости и стол брони (`update`).
 *
 * Бронь изменили, пока открыта правка (вторая хостес, «Детали»): правка
 * переносится на живую бронь (`rebaseEdit`) — поля, которые хостес уже
 * поменяла, остаются её, остальные берутся из живой брони, сохранение идёт с
 * её ревизией; подсказка в шаге говорит, что изменилось. Бронь ушла из
 * «ждём» (посадили, отменили) — правка закрывается с объяснением (`onClosed`).
 */
export function useReservationEdit({
  r, active, gone, onBack, onSaved, onClosed,
}: {
  r: HallDayReservation;
  /** Правка открыта на экране: только тогда она следит за живой бронью. */
  active: boolean;
  /** Брони больше нет в этом дне — правка закрывается. */
  gone: boolean;
  onBack: () => void;
  onSaved: () => void;
  /** Бронь больше нельзя править: вернуться в просмотр (текст уже показан). */
  onClosed: () => void;
}) {
  const hall = useHall();
  const { day, today } = hall;
  const screenDate = day.businessDate;
  const nowToday = shiftDayMinutes(hall.nowMin, screenDate, today);
  const { requestFor, snapshot, adopt } = useRequestKeys();

  // Значения и ревизия брони на момент «Изменить»: правка идёт от них.
  const [base, setBase] = useState<{ value: EditValue; revision: number } | null>(null);
  // Подсказка после переноса правки на изменённую бронь.
  const [notice, setNotice] = useState<string | null>(null);
  const [step, setStep] = useState<1 | 2>(1);
  const [when, setWhen] = useState<WhenValue | null>(null);
  const [tableIds, setTableIds] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Номера автомобилей резерва (для пропуска) и добавленные сейчас — уходят командой `details`.
  const [cars, setCars] = useState<string[]>([]);
  const [addedCars, setAddedCars] = useState<string[]>([]);
  const [carsToGuest, setCarsToGuest] = useState(false);
  // «Условия» мероприятия: как в резерве при открытии правки и как введены сейчас.
  const [termsBase, setTermsBase] = useState<EventTermsDraft>(EMPTY_TERMS);
  const [terms, setTerms] = useState<EventTermsDraft>(EMPTY_TERMS);
  // «Условия» резерва, которые форма уже видела: изменились с другого устройства — переносим.
  const seenTerms = useRef<string | null>(null);

  const begin = useCallback(() => {
    // Страница перезагрузилась на новую версию посреди правки этой брони — открыть
    // правку с введённым. Бронь уже изменилась (правка успела записаться) — правка
    // переносится на живую бронь обычным путём (эффект ниже).
    const d = takeRestoredDraft<EditDraft>(EDIT_DRAFT_FORM);
    if (d && d.reservationId === r.id) {
      adopt(d.keys);
      setBase(d.base);
      setWhen(d.when);
      setTableIds(d.tableIds);
      setCars(d.cars);
      setAddedCars(d.addedCars);
      setCarsToGuest(d.carsToGuest);
      setTermsBase(d.termsBase ?? termsDraftOf(r.eventTerms));
      seenTerms.current = JSON.stringify(d.termsBase ?? termsDraftOf(r.eventTerms));
      setTerms(d.terms ?? d.termsBase ?? termsDraftOf(r.eventTerms));
      setStep(d.step);
      setError(null);
      setNotice(RESTORED_TEXT);
      return;
    }
    const value = editValueOf(r, screenDate);
    setBase({ value, revision: r.revision });
    setWhen({ date: value.date, startMin: value.startMin, durationMin: value.durationMin, partySize: value.partySize, console: value.console, vip: value.vip });
    setTableIds(r.tableIds);
    setCars(r.cars);
    setAddedCars([]);
    setCarsToGuest(false);
    setTermsBase(termsDraftOf(r.eventTerms));
    setTerms(termsDraftOf(r.eventTerms));
    seenTerms.current = JSON.stringify(termsDraftOf(r.eventTerms));
    setStep(1);
    setError(null);
    setNotice(null);
  }, [r, screenDate, adopt]);

  // Чужая правка брони, пока открыта эта: перенести введённое на живую бронь. Своё
  // сохранение (pending) не в счёт — после него правка закрывается.
  useEffect(() => {
    if (!active || pending || !base || !when) return;
    if (gone) {
      toast.info("Резерв перенесли на другой день или удалили — правка закрыта");
      setBase(null);
      onClosed();
      return;
    }
    if (r.revision === base.revision) return;
    if (r.state !== "booked") {
      toast.info(r.state === "seated" ? "Гостей уже посадили — правка резерва закрыта" : "Резерв уже закрыли — правка не сохранится");
      setBase(null);
      onClosed();
      return;
    }
    const live = editValueOf(r, screenDate);
    const { value, taken, kept } = rebaseEdit(base.value, { ...when, tableIds }, live);
    setBase({ value: live, revision: r.revision });
    setWhen({ date: value.date, startMin: value.startMin, durationMin: value.durationMin, partySize: value.partySize, console: value.console, vip: value.vip });
    setTableIds(value.tableIds);
    setError(null);
    setNotice(theirsText(taken, kept));
  }, [active, gone, pending, base, when, tableIds, r, screenDate, onClosed]);

  // «Условия» изменили с другого устройства, пока открыта правка: нетронутые поля —
  // новые значения, введённое хостес остаётся её; сравнение и отправка — от новых.
  const liveTerms = useMemo(() => termsDraftOf(r.eventTerms), [r.eventTerms]);
  useEffect(() => {
    if (!active || !base) return;
    const key = JSON.stringify(liveTerms);
    if (seenTerms.current === key) return;
    seenTerms.current = key;
    const next = rebaseTerms(termsBase, terms, liveTerms);
    setTermsBase(next.base);
    setTerms(next.mine);
  }, [active, base, liveTerms, termsBase, terms]);

  // Другой день: его столы и брони читаем при входе на шаг «Стол».
  const [other, setOther] = useState<{ date: string; day: HallDay } | null>(null);
  const [otherError, setOtherError] = useState<string | null>(null);
  const otherSeq = useRef(0);
  const loadOther = useCallback(async (date: string) => {
    const n = ++otherSeq.current;
    setOtherError(null);
    try {
      const next = unwrapAction(await loadHallDay(date));
      if (n === otherSeq.current) setOther({ date, day: next });
    } catch (e) {
      if (n === otherSeq.current) setOtherError(errorText(e, "Не удалось загрузить столы на этот день"));
    }
  }, []);
  const date = when?.date ?? screenDate;
  const sameDay = date === screenDate;
  useEffect(() => {
    if (step === 2 && !sameDay) void loadOther(date);
  }, [step, sameDay, date, loadOther]);
  const dayData = sameDay ? day : other?.date === date ? other.day : null;

  const favIds = useMemo(() => r.guest?.favTableIds ?? [], [r.guest]);
  const ranking = useMemo(() => {
    if (!dayData || !when || when.startMin === null) return null;
    // Сама бронь стол не занимает: её прежнее время освобождается. Период каждого
    // стола — по правилу базы (`tableBounds`): оставшиеся столы держат свой since,
    // новые база берёт не раньше «сейчас».
    const nowDay = sameDay ? hall.nowMin : dayData.nowMin;
    return rankTables(dayData.tables, editOccupancy(r, dayOccupancy(dayData), {
      startMin: sameDay ? when.startMin : Number.NaN, durationMin: when.durationMin,
    }), {
      startMin: when.startMin, durationMin: when.durationMin, partySize: when.partySize,
      console: when.console, vip: when.vip, nowMin: nowDay,
      periodFor: editPeriodFor(r, { startMin: when.startMin, durationMin: when.durationMin }, nowDay,
        (m) => shiftDayMinutes(m, screenDate, when.date)),
    }, favIds);
  }, [dayData, when, r, sameDay, hall.nowMin, favIds, screenDate]);

  // Столы, которые с новым временем заняты, снимаются; другие сами не подставляются.
  useEffect(() => {
    if (step !== 2 || !ranking) return;
    setTableIds((ids) => {
      const kept = keepSelection(ids, ranking);
      return kept.length === ids.length ? ids : kept;
    });
  }, [step, ranking]);

  // Стол брони не подходит под новое время или гостей — сказать почему.
  const miss = useMemo(
    () => (ranking && base ? missedTable(ranking, base.value.tableIds, dayData?.tables ?? []) : null),
    [ranking, base, dayData],
  );

  const selected = dayData ? tablesOf(dayData, tableIds) : [];
  const next: EditValue | null = when && when.startMin !== null
    ? { date: when.date, startMin: when.startMin, durationMin: when.durationMin, partySize: when.partySize, tableIds, console: when.console, vip: when.vip }
    : null;
  const consoleCode = selected.find((t) => t.console)?.console ?? null;
  const input = base && next ? updateInput(base.value, next, day.timezone, consoleCode) : {};
  const changed = Object.keys(input).length > 0;
  const carsChanged = cars.length !== r.cars.length || cars.some((c) => !r.cars.includes(c));
  // «Условия» — только у мероприятия (2+ стола после правки); у одного стола не показываются и не шлются.
  const event = isEvent({ channel: r.channel, tableIds });
  // Потолок гостей на шаге «Когда»: столы выбирают следом, и резерв, который ещё ждут гостей,
  // можно превратить в мероприятие (до 500); одиночный стол больше 60 не примет шаг «Стол»
  // (вместимость) и база. Посадка без резерва и сидящие — по текущим столам.
  const partyMax = event || (r.channel !== "walk_in" && r.state === "booked") ? MAX_PARTY_EVENT : MAX_PARTY_SINGLE;
  const termsInput = event ? termsChanges(termsBase, terms) : {};
  const termsChanged = !!termsInput && Object.keys(termsInput).length > 0;
  const anyChange = changed || carsChanged || termsChanged;
  const problem = when && ranking ? selectionProblem(selected, ranking, when.partySize) : null;
  // Почему «Сохранить»/«Продолжить» недоступны: неверная сумма в «Условиях».
  const termsHint = termsInput ? null : "Проверьте сумму в «Условиях»";
  const noteId = useId();
  // Номера видно только с правом на подробности гостя (как в мини-карточке).
  const showCars = day.canSeeDetails;
  const carChips = [...new Set([...(r.guest?.cars ?? []), ...r.cars, ...addedCars])];

  // Черновик на время выкатки: пока правка открыта.
  useDeployDraft(EDIT_DRAFT_FORM, active && base !== null && when !== null, base && when ? {
    reservationId: r.id, base, step, when, tableIds, cars, addedCars, carsToGuest, termsBase, terms, keys: snapshot(),
  } satisfies EditDraft : null);

  const save = async () => {
    if (pending || !base || !next || !anyChange || tableIds.length === 0 || !termsInput) return;
    if (changed && problem) return;
    setPending(true);
    setError(null);
    try {
      let revision = base.revision;
      if (changed) {
        const key = `update:${r.id}:${revision}:${JSON.stringify(input)}`;
        const res = await hall.apply(await reservationCommand("update", { id: r.id, revision, request: requestFor(key), input }));
        revision = res.revision;
        // Перенос уже записан: если автомобили не сохранятся, повтор не должен слать его снова.
        setBase({ value: next, revision });
      }
      if (termsChanged) {
        const key = `terms:${r.id}:${revision}:${JSON.stringify(termsInput)}`;
        const res = await hall.apply(await reservationCommand("terms", { id: r.id, revision, request: requestFor(key), input: termsInput }));
        revision = res.revision;
        // Условия записаны: повтор после ошибки с автомобилями их не шлёт.
        setTermsBase(terms);
        setBase((b) => (b ? { ...b, revision } : b));
      }
      // Автомобили — командой «details» (она же добавит новые номера в карточку гостя).
      if (carsChanged) {
        const carsInput = { cars, carsToGuest };
        const key = `details:${r.id}:${revision}:${JSON.stringify(carsInput)}`;
        await hall.apply(await reservationCommand("details", { id: r.id, revision, request: requestFor(key), input: carsInput }));
      }
      const moved = "startsAt" in input;
      toast.success(moved ? `Резерв перенесён на ${dayLabel(next.date, today)}, ${formatClock(next.startMin)}` : "Резерв изменён");
      onSaved();
    } catch (e) {
      setError(errorText(e, "Не удалось изменить резерв. Проверьте соединение и повторите"));
      if (!sameDay) void loadOther(next.date);
    } finally {
      setPending(false);
    }
  };

  const summary = when && when.startMin !== null
    ? `${dayLabel(when.date, today)}, ${formatClock(when.startMin)}–${formatClock(when.startMin + when.durationMin)} · ${guestCount(when.partySize)}`
    : "";
  const canTables = !!when && when.startMin !== null;
  const goStep = (n: 1 | 2) => {
    if (n === 2 && !canTables) return;
    setError(null);
    setStep(n);
  };

  const parts: PanelParts = {
    title: "Правка резерва",
    description: [r.guest?.name ?? NO_GUEST, summary].filter(Boolean).join(" · ").replace(/^./, (c) => c.toUpperCase()),
    headerBottom: (
      <WizardSteps
        labels={EDIT_STEPS}
        label="Шаги правки резерва"
        current={step}
        isDone={(n) => n < step}
        canGo={(n) => n === 1 || canTables}
        onGo={(n) => goStep(n as 1 | 2)}
      />
    ),
    body: (
      <div key={step} className="motion-step-in flex flex-col gap-5">
        {notice && (
          <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[13px]">
            {notice}
          </p>
        )}
        {step === 1 && when && (
          <BookingStepWhen
            value={when}
            onChange={(patch) => setWhen((w) => (w ? { ...w, ...patch } : w))}
            today={today}
            nowToday={nowToday}
            dayStartHour={day.dayStartHour}
            maxParty={partyMax}
          />
        )}
        {step === 1 && when && showCars && (
          <DrawerSection title="Автомобиль" actions={<span className="text-[13px] text-muted-foreground">для пропуска</span>}>
            <CarsPicker
              cars={carChips}
              selected={cars}
              onToggle={(c) => setCars((cs) => (cs.includes(c) ? cs.filter((x) => x !== c) : [...cs, c]))}
              onAdd={(p) => {
                if (!carChips.includes(p)) setAddedCars((a) => [...a, p]);
                setCars((cs) => (cs.includes(p) ? cs : [...cs, p]));
              }}
              remember={r.guest && cars.some((c) => !(r.guest?.cars ?? []).some((g) => g.toUpperCase() === c.toUpperCase()))
                ? { value: carsToGuest, onChange: setCarsToGuest }
                : null}
            />
          </DrawerSection>
        )}
        {step === 1 && when && event && <EventTermsSection value={terms} onChange={setTerms} />}
        {step === 2 && when && when.startMin !== null && (
          <BookingStepTables
            ranking={ranking}
            reservations={dayData ? dayOccupancy(dayData) : []}
            halls={dayData?.halls ?? day.halls}
            selected={tableIds}
            onToggle={(id) => setTableIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]))}
            onPickPair={(pair: TablePair) => setTableIds(pair.tables.map((t) => t.id))}
            summary={summary}
            loadError={sameDay ? null : otherError}
            onRetry={() => void loadOther(when.date)}
            error={error}
            prefillMiss={miss}
          />
        )}
        {/* Резерв стал мероприятием в этой же правке (выбрали 2+ стола) — «Условия» сразу здесь. */}
        {step === 2 && when && event && <EventTermsSection value={terms} onChange={setTerms} />}
      </div>
    ),
    footer: step === 1 ? (
      <TablesFooter summary={<FooterNote id={noteId}>{termsHint && <span className="text-amber-700 dark:text-amber-400">{termsHint}</span>}</FooterNote>}>
        <Button variant="ghost" className="mr-auto" onClick={onBack}><ChevronLeft />Назад</Button>
        {/* Поменяли только машины или «Условия» — сохранить сразу, без шага «Стол». */}
        {(carsChanged || termsChanged) && !changed ? (
          <Button disabled={!termsInput} aria-describedby={termsHint ? noteId : undefined} status={pending ? "pending" : undefined} onClick={() => void save()}>
            <Check />
            Сохранить
          </Button>
        ) : (
          <Button disabled={!canTables || !termsInput} aria-describedby={termsHint ? noteId : undefined} onClick={() => goStep(2)}>Продолжить</Button>
        )}
      </TablesFooter>
    ) : (
      <TablesFooter summary={<SelectionSummary id={noteId} tables={selected} problem={(ranking ? problem : null) ?? termsHint} event={r.channel !== "walk_in"} />}>
        <Button variant="ghost" className="mr-auto" disabled={pending} onClick={() => goStep(1)}><ChevronLeft />Назад</Button>
        <Button
          disabled={!anyChange || !ranking || problem !== null || !termsInput}
          aria-describedby={problem || termsHint ? noteId : undefined}
          status={pending ? "pending" : undefined}
          onClick={() => void save()}
        >
          <Check />
          Сохранить
        </Button>
      </TablesFooter>
    ),
    dirty: anyChange,
    stepKey: step,
  };
  return { begin, parts };
}

type MoveBase = { revision: number; tableIds: string[]; state: HallDayReservation["state"] };
const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id) => b.includes(id));

/**
 * «Пересадить»: другой стол (или столы) на ту же бронь (`move`).
 *
 * Как «Изменить»: ревизия, столы и состояние брони запоминаются при открытии, и
 * команда уходит с этой ревизией — бронь, которую тем временем пересадили с
 * другого устройства, база не пересадит молча поверх («Бронь уже изменилась»).
 * Пока пересадка открыта, изменения брони видны сразу: другие столы или посадка —
 * выбор сбрасывается с подсказкой; бронь закрыли или перенесли в другой день —
 * пересадка закрывается с объяснением.
 */
export function useReservationMove({
  r, active, gone, onBack, onMoved, onClosed,
}: {
  r: HallDayReservation;
  /** Пересадка открыта на экране: только тогда она следит за живой бронью. */
  active: boolean;
  /** Брони больше нет в этом дне — пересадка закрывается. */
  gone: boolean;
  onBack: () => void;
  onMoved: () => void;
  /** Бронь больше нельзя пересадить: вернуться в просмотр (текст уже показан). */
  onClosed: () => void;
}) {
  const hall = useHall();
  const { day } = hall;
  const { requestFor } = useRequestKeys();
  const [base, setBase] = useState<MoveBase | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tableIds, setTableIds] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const begin = useCallback(() => {
    setBase({ revision: r.revision, tableIds: r.tableIds, state: r.state });
    setTableIds([]);
    setError(null);
    setNotice(null);
  }, [r]);

  // Бронь изменили, пока открыта пересадка. Своя команда (pending) не в счёт — после
  // неё пересадка закрывается.
  useEffect(() => {
    if (!active || pending || !base) return;
    if (gone) {
      toast.info("Резерв перенесли на другой день или удалили — пересадка закрыта");
      setBase(null);
      onClosed();
      return;
    }
    if (r.revision === base.revision) return;
    if (r.state !== "booked" && r.state !== "seated") {
      toast.info("Резерв уже закрыли — пересадка закрыта");
      setBase(null);
      onClosed();
      return;
    }
    if (r.state !== base.state || !sameIds(r.tableIds, base.tableIds)) {
      const now = tablesOf(day, r.tableIds);
      setTableIds([]);
      setNotice(r.state !== base.state
        ? "Гостей посадили с другого устройства. Выберите стол заново."
        : `Резерв пересадили с другого устройства${now.length ? `: сейчас ${tablesLabel(now)}` : ""}. Выберите стол заново.`);
    } else {
      setNotice("Резерв изменили с другого устройства. Проверьте выбранный стол.");
    }
    setError(null);
    setBase({ revision: r.revision, tableIds: r.tableIds, state: r.state });
  }, [active, gone, pending, base, r, day, onClosed]);

  const favIds = useMemo(() => r.guest?.favTableIds ?? [], [r.guest]);
  const ranking = useMemo(
    () => moveRanking(day.tables, hall.occupancy, r, hall.nowMin, favIds),
    [day.tables, hall.occupancy, r, hall.nowMin, favIds],
  );
  // Стол, который тем временем заняли, снимается; другой сам не подставляется.
  useEffect(() => {
    setTableIds((ids) => {
      const kept = keepSelection(ids, ranking);
      return kept.length === ids.length ? ids : kept;
    });
  }, [ranking]);

  const current = tablesOf(day, r.tableIds);
  const selected = tablesOf(day, tableIds);
  const problem = selectionProblem(selected, ranking, r.partySize);
  const noteId = useId();
  const { confirm, dialog: sharedDialog } = useConfirm();
  const sameParty = useSameParty();
  const seated = r.state === "seated";
  // Новый стол база занимает не раньше «сейчас»: строка «20:30–22:00 · 2 гостя» — то, на что нужен стол.
  const from = seated ? hall.nowMin : Math.max(r.startMin, hall.nowMin);

  const submit = async () => {
    if (pending || problem || !base) return;
    const ids = [...tableIds].sort();
    // Пересадка сидящих к другой компании или к резерву — сначала спросить (499).
    let join: readonly HallDayReservation[] = [];
    if (seated) {
      // За новым столом посадка, записанная кассой, — «Это они же?»; о ней дальше не спрашиваем.
      const party = await sameParty.ask(selected.filter((t) => !r.tableIds.includes(t.id)), "Пересадить", r.id);
      if (!party) return;
      if (party.same) join = party.cash;
      const asked = new Set(party.cash.map((x) => x.id));
      const askedTables = new Set(party.cash.flatMap((x) => x.tableIds));
      const rest = hall.occupancy.filter((x) => !asked.has(x.id));
      const question = seatWarning(
        selected.map((t) => sharedAt(t, rest, hall.nowMin, partyName, { excludeId: r.id, untilMin: r.startMin + r.durationMin })),
        cashierSeatQuestion(selected.map((t) => ({ code: t.code, order: askedTables.has(t.id) ? undefined : hall.cashier.get(t.id) })), hall.day.timezone, "пересадить"),
        "пересадить",
      );
      if (question && !(await confirm({ tone: "warning", ...question, confirmLabel: "Пересадить" }))) return;
    }
    const revision = base.revision;
    const key = `move:${r.id}:${revision}:${ids.join(",")}`;
    setPending(true);
    setError(null);
    try {
      await hall.apply(await reservationCommand("move", { id: r.id, revision, request: requestFor(key), input: { tableIds: ids } }));
      if (join.length) {
        try {
          await sameParty.merge(r.id, join);
        } catch (e) {
          toast.error(`Гости пересажены, но объединить с посадкой по кассе не удалось: ${errorText(e, "проверьте стол")}`);
        }
      }
      const where = selected.length > 1 ? `за столами ${selected.map((t) => t.code).join(", ")}` : `за столом ${selected[0].code}`;
      toast.success(seated ? `${firstName(r.guest)} теперь ${where}` : `Резерв перенесён на ${tablesLabel(selected)}`);
      onMoved();
    } catch (e) {
      setError(errorText(e, "Не удалось пересадить. Проверьте соединение и повторите"));
    } finally {
      setPending(false);
    }
  };

  const parts: PanelParts = {
    title: seated ? "Пересадка" : "Другой стол",
    description: [r.guest?.name ?? NO_GUEST, current.length ? `сейчас ${tablesLabel(current)}` : null].filter(Boolean).join(" · "),
    body: (
      <div className="motion-step-in flex flex-col gap-5">
        {notice && (
          <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[13px]">
            {notice}
          </p>
        )}
        <BookingStepTables
          ranking={ranking}
          // Занятость с гостями прошлых дней: «Не подходят» называет и их.
          reservations={hall.occupancy}
          halls={day.halls}
          selected={tableIds}
          onToggle={(id) => setTableIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]))}
          onPickPair={(pair: TablePair) => setTableIds(pair.tables.map((t) => t.id))}
          summary={`${formatClock(from)}–${formatClock(Math.max(from, r.startMin + r.durationMin))} · ${guestCount(r.partySize)}`}
          loadError={null}
          onRetry={() => {}}
          error={error}
          emptyText="Свободных столов на это время нет."
        />
        {sharedDialog}
        {sameParty.dialog}
      </div>
    ),
    footer: (
      <TablesFooter summary={<SelectionSummary id={noteId} tables={selected} problem={selected.length ? problem : null} event={r.channel !== "walk_in"} />}>
        <Button variant="ghost" className="mr-auto" disabled={pending} onClick={onBack}><ChevronLeft />Назад</Button>
        <Button disabled={problem !== null} aria-describedby={problem && selected.length ? noteId : undefined} status={pending ? "pending" : undefined} onClick={() => void submit()}>
          <ArrowRightLeft />
          {!selected.length
            ? seated ? "Пересадить" : "Перенести"
            : seated
              ? `Пересадить ${selected.length > 1 ? "за столы" : "за стол"} ${selected.map((t) => t.code).join(", ")}`
              : `Перенести на ${tablesLabel(selected)}`}
        </Button>
      </TablesFooter>
    ),
    dirty: false,
  };
  return { begin, parts };
}
