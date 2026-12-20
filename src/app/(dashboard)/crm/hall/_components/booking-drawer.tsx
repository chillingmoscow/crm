"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft } from "lucide-react";
import { toast } from "sonner";
import { useDiscardGuard } from "@/components/shared/discard-changes-dialog";
import { formatRub } from "@/components/shared/money";
import { Button } from "@/components/ui/button";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { errorText } from "@/lib/actions/error-text";
import { unwrapAction } from "@/lib/actions/result";
import {
  channelForContact, contactValid, dayLabel, DEFAULT_DURATION_MIN, guestInput, keepSelection, reentrySelection,
  rankTables, selectionProblem, shiftDayMinutes, startAllowed, tablesLabel, type BookingGuest, type TablePair,
} from "@/lib/hall/booking";
import { eventTermsInput, isEvent } from "@/lib/hall/event";
import { hookahMixError } from "@/lib/hall/hookah";
import { liveRevision } from "@/lib/hall/live-reservation";
import { depositFor } from "@/lib/hall/deposit";
import { dayOccupancy, type HallDay } from "@/lib/hall/map";
import { dayMinutesToIso, formatClock, formatDuration } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { countRu } from "@/lib/format/plural";
import { cn } from "@/lib/utils";
import { useDeployDraft } from "@/lib/deploy/client";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import { randomUuid } from "@/lib/hall/uuid";
import { loadHallDay, reservationCommand } from "./hall-actions";
import {
  BookingStepDetails, depositAmountValue, EMPTY_TERMS, HOOKAH_MIX_ID, needsPhone, type BookingChannel, type DetailsValue,
} from "./booking-step-details";
import { BookingStepGuest } from "./booking-step-guest";
import { friendsInHall } from "@/lib/hall/friends";
import { BookingStepTables, FooterNote, SelectionSummary, TablesFooter } from "./booking-step-tables";
import { BookingStepWhen, type WhenValue } from "./booking-step-when";
import { useHall, type BookingPrefill } from "./hall-context";
import { firstName, guestCount } from "./table-card";
import { useRequestKeys } from "./use-reservation-actions";

type Step = 1 | 2 | 3 | 4;
const STEPS = ["Гость", "Когда", "Стол", "Детали"] as const;

type Created = {
  id: string;
  revision: number;
  tables: HallTable[];
  date: string;
  startMin: number;
  durationMin: number;
  partySize: number;
  channel: BookingChannel;
  /** Машины, отмеченные в «Деталях» сразу (первая машина гостя). */
  initialCars: string[];
};

/** Имя черновика «Нового резерва» (безопасная выкатка, src/lib/deploy/client.ts). */
export const BOOKING_DRAFT_FORM = "hall.booking";

/** Черновик формы: всё введённое и ключи запросов — повтор после перезагрузки не создаст второй резерв. */
export type BookingDraft = {
  step: Step;
  guest: BookingGuest | null;
  when: WhenValue;
  tableIds: string[];
  request: string;
  created: Created | null;
  details: DetailsValue | null;
  sentDetails: string | null;
  /** «Условия», уже записанные в мероприятие (повтор «Готово» их не шлёт). */
  sentTerms?: string | null;
  keys: Record<string, string>;
};

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

const guestName = (g: BookingGuest | null) => (g?.kind === "existing" ? g.guest.name : g?.name.trim() ?? "");

/**
 * «Новая бронь» — боковая панель в четыре шага, в порядке телефонного
 * звонка: «Гость → Когда → Стол → Детали». Пройденные шаги кликабельны до
 * создания брони; подзаголовок копит выбранное. Бронь создаётся на шаге
 * «Стол» (`reservationCommand("create")`) и сразу видна на экране; «Детали»
 * дописывают её (`details`, `deposit`) или пропускаются.
 *
 * Ключ запроса создания — один на открытую панель: повтор после ошибки сети
 * уходит с тем же ключом, и база не создаст вторую бронь; правка после отказа
 * базы (стол заняли) — тоже с ним (отказ ключ не занимает). Ключ живёт и в
 * черновике (`BookingDraft`): после перезагрузки на новую версию панель
 * открывается с введённым и плашкой, а если резерв уже создан — база вернёт
 * его (`repeated`).
 * Ошибка базы (стол заняли из другой вкладки) показывается в шаге, введённое
 * не теряется.
 */
/** Сколько галочка «Готово» видна до закрытия панели, мс. */
const DONE_HOLD_MS = 650;

export function BookingDrawer({ open, prefill, onClose }: { open: boolean; prefill: BookingPrefill; onClose: () => void }) {
  const hall = useHall();
  const { day, today } = hall;
  const screenDate = day.businessDate;
  // «Сейчас» в минутах сегодняшнего рабочего дня (на экране может быть другой день).
  const nowToday = shiftDayMinutes(hall.nowMin, screenDate, today);

  // Черновик после обновления приложения: всё введённое — как было.
  const restored = prefill.draft as BookingDraft | undefined;
  const [restoredBanner, setRestoredBanner] = useState(!!restored);
  // Гость из карточки гостя (или найденный сервером по ссылке) — сразу «Когда».
  const [step, setStep] = useState<Step>(restored?.step ?? (prefill.guest ? 2 : 1));
  const [guest, setGuest] = useState<BookingGuest | null>(
    restored ? restored.guest : prefill.guest ? { kind: "existing", guest: prefill.guest } : null,
  );
  const [when, setWhen] = useState<WhenValue>(() => {
    if (restored) return restored.when;
    const date = hall.isPast ? today : screenDate;
    const start = prefill.startMin;
    const ok = start !== undefined && !hall.isPast && startAllowed(start, date === today ? nowToday : null);
    // «Подобрать стол» → «Забронировать»: условия подбора переходят в бронь.
    return {
      date, startMin: ok ? start : null, durationMin: prefill.durationMin ?? DEFAULT_DURATION_MIN, partySize: prefill.partySize ?? 2,
      console: prefill.console ?? false, vip: prefill.vip ?? false,
    };
  });
  const [tableIds, setTableIds] = useState<string[]>(restored?.tableIds ?? prefill.tableIds ?? []);
  const [created, setCreated] = useState<Created | null>(restored?.created ?? null);
  // Черновик прошлой версии мог быть без «Условий».
  const [details, setDetails] = useState<DetailsValue | null>(
    restored?.details
      ? { ...restored.details, terms: restored.details.terms ?? EMPTY_TERMS, hookahMix: restored.details.hookahMix ?? "" }
      : null,
  );
  const [request] = useState(() => restored?.request ?? randomUuid());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const top = useRef<HTMLDivElement>(null);

  // Другой день: столы и брони читаем при входе на шаг «Стол».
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
  const sameDay = when.date === screenDate;
  useEffect(() => {
    if (step === 3 && !sameDay) void loadOther(when.date);
  }, [step, sameDay, when.date, loadOther]);
  const dayData = sameDay ? day : other?.date === when.date ? other.day : null;

  const favIds = useMemo(() => (guest?.kind === "existing" ? guest.guest.favTableIds : []), [guest]);
  // Знакомые гостя за столами сейчас — метки в шаге «Стол» (резерв на сегодня, гость из
  // базы, с правом на подробности). Занятость — дня резерва (`dayData`: экран или
  // догруженный другой день), а не дня на экране.
  const friendTables =
    guest?.kind === "existing" && when.date === today && dayData && hall.day.canSeeDetails
      ? friendsInHall(guest.guest.friendIds, "", dayOccupancy(dayData), dayData.tables)
      : [];
  const ranking = useMemo(() => {
    if (!dayData || when.startMin === null) return null;
    return rankTables(dayData.tables, dayOccupancy(dayData), {
      startMin: when.startMin, durationMin: when.durationMin, partySize: when.partySize,
      console: when.console, vip: when.vip, nowMin: sameDay ? hall.nowMin : dayData.nowMin,
    }, favIds);
  }, [dayData, when, sameDay, hall.nowMin, favIds]);

  // Выбор столов: занятые с тех пор снимаются; при первом показе шага — лучший стол.
  // Восстановленный черновик: столы уже выбраны хостес — не подбирать заново.
  const autoPicked = useRef(!!restored);
  const prefilledTables = (prefill.tableIds?.length ?? 0) > 0;
  useEffect(() => {
    if (step !== 3 || !ranking || created) return;
    // Флаг — вне функции обновления: StrictMode вызывает её дважды.
    const first = !autoPicked.current;
    autoPicked.current = true;
    setTableIds((ids) => {
      const kept = keepSelection(ids, ranking);
      // Стол с карточки или таймлайна, который не подходит, другим не подменяем:
      // шаг скажет «Стол N не подходит: …», выбирает хостес.
      if (first && prefilledTables) return kept.length ? kept : keepSelection(prefill.tableIds ?? [], ranking);
      // Возврат на шаг (сменили время или гостей): один стол, который больше не подходит, —
      // лучший стол, как раньше; несколько столов (мероприятие) — снимаются только занятые.
      if (first) return reentrySelection(ids, ranking);
      return kept.length === ids.length ? ids : kept;
    });
  }, [step, ranking, created, prefilledTables, prefill.tableIds]);

  const guestReady =
    guest?.kind === "existing" || (guest?.kind === "new" && guest.name.trim() !== "" && contactValid(guest.contactKind, guest.contact));
  const canGo = (n: Step) => {
    if (created) return n === 4;
    if (n >= 2 && !guestReady) return false;
    if (n >= 3 && when.startMin === null) return false;
    return n <= 3;
  };
  const goStep = (n: Step) => {
    if (!canGo(n)) return;
    if (n < 3) autoPicked.current = false;
    setError(null);
    setStep(n);
    top.current?.scrollIntoView({ block: "start" });
  };

  // Стол с карточки или таймлайна не подходит под время и гостей — сказать почему.
  const prefillMiss = useMemo(() => {
    if (!prefilledTables || !ranking) return null;
    // «Не подходят» тоже можно отметить (мероприятие), но стол с карточки один — сказать почему он не годится.
    const ok = new Set([...ranking.fit.map((x) => x.table.id), ...ranking.pairs.flatMap((p) => p.tables.map((t) => t.id))]);
    const id = (prefill.tableIds ?? []).find((x) => !ok.has(x));
    if (!id) return null;
    const row = ranking.unfit.find((r) => r.table.id === id) ?? null;
    const table = row?.table ?? dayData?.tables.find((t) => t.id === id) ?? null;
    return table ? { table, row } : null;
  }, [prefilledTables, ranking, prefill.tableIds, dayData]);

  const tablesById = useMemo(() => new Map((dayData?.tables ?? day.tables).map((t) => [t.id, t])), [dayData, day.tables]);
  const selectedTables = tableIds.map((id) => tablesById.get(id)).filter((t): t is HallTable => !!t);
  const problem = ranking ? selectionProblem(selectedTables, ranking, when.partySize) : null;

  // Ключи запросов «Деталей» и депозита: по действию и введённым данным. Повтор тех же данных — тот же ключ.
  const { requestFor, snapshot } = useRequestKeys(restored?.keys);

  const create = async () => {
    if (pending || !guest || when.startMin === null || !ranking || selectionProblem(selectedTables, ranking, when.partySize)) return;
    const channel = guest.kind === "new" && guest.contact.trim() ? channelForContact(guest.contactKind) : "call";
    const consoleTable = selectedTables.find((t) => t.console);
    const wants = when.console || when.vip
      ? { ...(when.console ? { console: consoleTable?.console ?? "ps5" } : {}), ...(when.vip ? { vip: true } : {}) }
      : null;
    const input = {
      startsAt: dayMinutesToIso(when.date, when.startMin, day.timezone),
      businessDate: when.date,
      durationMin: when.durationMin,
      partySize: when.partySize,
      tableIds: [...tableIds].sort(),
      channel,
      guest: guestInput(guest),
      wants,
    };
    setPending(true);
    setError(null);
    try {
      const res = await hall.apply(await reservationCommand("create", { request, input }));
      setRestoredBanner(false);
      if (res.repeated) {
        // Резерв создан ещё до обновления приложения, а форму после него поправили:
        // второго резерва нет — показываем созданный, правку хостес сделает в нём.
        toast.info("Этот резерв уже был сохранён до обновления приложения — проверьте его");
        onClose();
        if (when.date === screenDate) hall.selectReservation(res.id);
        return;
      }
      const initialCars = guest.kind === "existing" ? guest.guest.cars.slice(0, 1) : [];
      const made: Created = {
        id: res.id, revision: res.revision, tables: selectedTables, date: when.date,
        startMin: when.startMin, durationMin: when.durationMin, partySize: when.partySize, channel, initialCars,
      };
      setCreated(made);
      setDetails({
        phone: "", rulesAck: false, cars: initialCars, newCars: [], carsToGuest: false,
        hookah: false, hookahMix: "", channel, wishes: "", depositMode: "calc", depositAmount: "", depositReason: "", terms: EMPTY_TERMS,
      });
      // Бронь на экране: если зал стола скрыт — добавить его к выбранным.
      const shownHalls = hall.hallIds;
      if (made.date === screenDate && shownHalls && !made.tables.some((t) => shownHalls.includes(t.hallId))) {
        hall.setHallIds([...shownHalls, made.tables[0].hallId]);
      }
      setStep(4);
      top.current?.scrollIntoView({ block: "start" });
    } catch (e) {
      setError(errorText(e, "Не удалось создать резерв. Проверьте соединение и повторите"));
      if (!sameDay) void loadOther(when.date);
    } finally {
      setPending(false);
    }
  };

  // Мероприятие (2+ стола): автодепозита VIP нет — депозит и предоплата в «Условиях».
  const event = !!created && isEvent({ channel: created.channel, tableIds: created.tables.map((t) => t.id) });
  const depositCalc = created && !event ? depositFor(created.tables, created.durationMin) : 0;
  const terms = event && details ? eventTermsInput(details.terms) : null;
  const depositInvalid = !!details && (event
    ? terms === null
    : details.depositMode !== "calc" && (
      !details.depositReason.trim() || (details.depositMode === "custom" && depositAmountValue(details.depositAmount) === null)
    ));

  const doneToast = (c: Created) => {
    const name = guest?.kind === "existing" ? firstName(guest.guest) : guestName(guest).split(" ")[0];
    toast.success(`Резерв ${dayLabel(c.date, today)} на ${formatClock(c.startMin)} · ${tablesLabel(c.tables)} · ${name}`);
  };

  // Детали, уже записанные в бронь: повтор «Готово» после ошибки депозита их не шлёт.
  const sentDetails = useRef<string | null>(restored?.sentDetails ?? null);
  const sentTerms = useRef<string | null>(restored?.sentTerms ?? null);
  // «Что приготовить» к кальяну обязательно: ошибка под полем — после первого «Готово».
  const [hookahTried, setHookahTried] = useState(false);
  const hookahMissing = details ? hookahMixError(details.hookah, details.hookahMix) : null;
  const finish = async () => {
    if (!created || !details || !guest || pending || depositInvalid) return;
    if (hookahMissing) {
      setHookahTried(true);
      document.getElementById(HOOKAH_MIX_ID)?.focus();
      return;
    }
    // Только то, что отличается от начальных значений шага (отмеченная заранее машина — не правка).
    const input: Record<string, unknown> = {};
    if (details.channel !== created.channel) input.channel = details.channel;
    if (details.wishes.trim()) input.wishes = details.wishes.trim();
    if (details.hookah) input.hookah = { prepare: true, mix: details.hookahMix.trim() || null };
    if (!sameSet(details.cars, created.initialCars)) {
      input.cars = details.cars;
      // Новые номера — в карточку гостя, только если хостес включила «Запомнить».
      input.carsToGuest = details.carsToGuest;
    }
    if (details.rulesAck) input.rulesAck = true;
    if (details.phone && needsPhone(guest)) input.phone = details.phone;
    const detailsJson = JSON.stringify(input);
    setPending(true);
    setError(null);
    try {
      let revision = liveRevision(hall.occupancy, created);
      if (Object.keys(input).length && sentDetails.current !== detailsJson) {
        const key = `details:${created.id}:${revision}:${detailsJson}`;
        const res = await hall.apply(await reservationCommand("details", {
          id: created.id, revision, request: requestFor(key), input,
        }));
        revision = res.revision;
        sentDetails.current = detailsJson;
        if (res.carsDropped) {
          toast.info(`В карточке гостя уже 20 автомобилей: ${countRu(res.carsDropped, "номер записан", "номера записаны", "номеров записаны")} только в резерв`);
        } else if (res.carsCapped) {
          toast.info("Не все номера автомобилей поместились в карточку гостя — они записаны в резерв");
        }
        // Новая ревизия — сразу в бронь панели: депозит и повтор идут от неё.
        setCreated((c) => (c ? { ...c, revision } : c));
      }
      // «Условия» мероприятия — после деталей: если что-то заполнено или уже записанное
      // очистили (тогда уходят пустые значения и стирают записанное).
      if (terms) {
        const termsJson = JSON.stringify(terms);
        const filled = terms.deposit !== null || terms.prepayment !== null || terms.note !== null;
        if ((filled || sentTerms.current !== null) && sentTerms.current !== termsJson) {
          const key = `terms:${created.id}:${revision}:${termsJson}`;
          const res = await hall.apply(await reservationCommand("terms", { id: created.id, revision, request: requestFor(key), input: terms }));
          revision = res.revision;
          sentTerms.current = termsJson;
          setCreated((c) => (c ? { ...c, revision } : c));
        }
      }
      if (depositCalc > 0 && details.depositMode !== "calc") {
        const dep = {
          final: details.depositMode === "none" ? 0 : depositAmountValue(details.depositAmount) ?? 0,
          reason: details.depositReason.trim(),
        };
        const key = `deposit:${created.id}:${revision}:${JSON.stringify(dep)}`;
        const res = await hall.apply(await reservationCommand("deposit", { id: created.id, revision, request: requestFor(key), input: dep }));
        setCreated((c) => (c ? { ...c, revision: res.revision } : c));
      }
      doneToast(created);
      // «Готово» на мгновение становится галочкой — и панель уезжает (docs/motion.md).
      setDone(true);
      doneTimer.current = window.setTimeout(onClose, DONE_HOLD_MS);
    } catch (e) {
      setError(errorText(e, "Не удалось сохранить детали резерва. Проверьте соединение и повторите"));
      setPending(false);
    }
  };

  const [done, setDone] = useState(false);
  // Черновик на время выкатки: пока панель открыта и не закрывается «Готово».
  useDeployDraft(BOOKING_DRAFT_FORM, open && !done, {
    step, guest, when, tableIds, request, created, details, sentDetails: sentDetails.current, sentTerms: sentTerms.current, keys: snapshot(),
  } satisfies BookingDraft);
  // Задержка закрытия после «Готово»: панель закрыли раньше — не звать onClose второй раз.
  const doneTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (doneTimer.current !== null) window.clearTimeout(doneTimer.current);
  }, []);

  const skip = () => {
    if (created) doneToast(created);
    onClose();
  };

  const dirty = !created && (guest !== null || step > 1);
  const { guard, dialog } = useDiscardGuard(dirty, "Введённые данные резерва будут потеряны.");

  // Подзаголовок копит выбранное: гость · когда · гостей · стол.
  const subtitle = (() => {
    const parts: string[] = [];
    const name = guestName(guest);
    if (name) parts.push(name);
    const c = created;
    if (c) {
      parts.push(`${dayLabel(c.date, today)}, ${formatClock(c.startMin)}–${formatClock(c.startMin + c.durationMin)}`, guestCount(c.partySize), tablesLabel(c.tables));
    } else {
      if (step > 2 && when.startMin !== null) {
        parts.push(`${dayLabel(when.date, today)}, ${formatClock(when.startMin)}–${formatClock(when.startMin + when.durationMin)}`, guestCount(when.partySize));
      }
      if (selectedTables.length && (step > 3 || prefill.tableIds?.length)) parts.push(tablesLabel(selectedTables));
    }
    if (parts.length) return parts.join(" · ").replace(/^./, (ch) => ch.toUpperCase());
    const pre = prefill.tableIds?.length ? tablesById.get(prefill.tableIds[0]) : undefined;
    return pre ? `Стол ${pre.code} · ${pre.name}` : "Как при приёме звонка: гость, время, стол";
  })();

  const noteId = useId();
  const footer = (() => {
    if (step === 1) {
      return (
        <>
          <Button variant="outline" onClick={() => guard(onClose)}>Отмена</Button>
          <Button disabled={!canGo(2)} onClick={() => goStep(2)}>Продолжить</Button>
        </>
      );
    }
    if (step === 2) {
      return (
        <>
          <Button variant="ghost" className="mr-auto" onClick={() => goStep(1)}><ChevronLeft />Назад</Button>
          <Button disabled={!canGo(3)} onClick={() => goStep(3)}>Продолжить</Button>
        </>
      );
    }
    if (step === 3) {
      return (
        <TablesFooter summary={<SelectionSummary id={noteId} tables={selectedTables} problem={ranking ? problem : null} event />}>
          <Button variant="ghost" className="mr-auto" disabled={pending} onClick={() => goStep(2)}><ChevronLeft />Назад</Button>
          <Button
            disabled={!ranking || problem !== null}
            aria-describedby={problem ? noteId : undefined}
            status={pending ? "pending" : undefined}
            onClick={() => void create()}
          >
            <Check />
            {!selectedTables.length
              ? "Зарезервировать"
              : selectedTables.length > 3
                ? `Зарезервировать ${countRu(selectedTables.length, "стол", "стола", "столов")}`
                : `Зарезервировать ${tablesLabel(selectedTables)}`}
          </Button>
        </TablesFooter>
      );
    }
    // Неверная сумма в «Условиях»: «Готово» недоступно — строка над кнопками говорит почему.
    // Пустое «Что приготовить» после «Готово» — тоже строка (и ошибка под полем).
    const termsHint = event && depositInvalid ? "Проверьте сумму в «Условиях»"
      : hookahTried && hookahMissing ? "Укажите, что приготовить к кальяну" : null;
    return (
      <TablesFooter summary={<FooterNote id={noteId}>{termsHint && <span className="text-amber-700 dark:text-amber-400">{termsHint}</span>}</FooterNote>}>
        <Button variant="outline" disabled={pending} onClick={skip}>Пропустить</Button>
        <Button
          disabled={depositInvalid}
          aria-describedby={termsHint ? noteId : undefined}
          status={done ? "success" : pending ? "pending" : undefined}
          onClick={() => void finish()}
        >
          Готово
        </Button>
      </TablesFooter>
    );
  })();

  const dayHours = created ? Math.ceil(created.durationMin / 60) : 0;
  const vipTables = created?.tables.filter((t) => t.isVip && t.vipHourPrice != null) ?? [];

  return (
    <>
      <EditDrawer
        open={open}
        onOpenChange={(next) => {
          if (next) return;
          // Пока бронь создаётся (или пишутся детали), панель не закрывается: бронь всё
          // равно создалась бы, а хостес не увидела бы ни уведомления, ни «Деталей».
          if (pending) return;
          if (created) skip();
          else guard(onClose);
        }}
        title={created ? "Резерв создан" : "Новый резерв"}
        description={subtitle}
        onEscapeKeyDown={(e) => {
          // Esc закрыл раскрытый список (время, поиск гостя) — панель остаётся.
          const target = e.target instanceof Element ? e.target : null;
          if (target?.closest('[role="combobox"][aria-expanded="true"]')) e.preventDefault();
        }}
        headerBottom={
          <WizardSteps
            labels={STEPS}
            label="Шаги резерва"
            current={step}
            isDone={(n) => n < step || (!!created && n < 4)}
            canGo={(n) => !created && n !== step && n < 4 && canGo(n as Step)}
            onGo={(n) => goStep(n as Step)}
          />
        }
        footer={footer}
      >
        <div key={step} ref={top} className="motion-step-in flex scroll-mt-6 flex-col gap-5">
          {restoredBanner && (
            <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[13px]">
              {RESTORED_TEXT}
            </p>
          )}
          {step === 1 && (
            <BookingStepGuest
              value={guest}
              onChange={setGuest}
              onContinue={() => goStep(2)}
              notFound={!!prefill.guestNotFound && guest === null}
            />
          )}
          {step === 2 && (
            <BookingStepWhen
              value={when}
              onChange={(patch) => setWhen((w) => ({ ...w, ...patch }))}
              today={today}
              nowToday={nowToday}
              dayStartHour={day.dayStartHour}
            />
          )}
          {step === 3 && when.startMin !== null && (
            <BookingStepTables
              ranking={ranking}
              reservations={dayData ? dayOccupancy(dayData) : []}
              halls={dayData?.halls ?? day.halls}
              selected={tableIds}
              onToggle={(id) => setTableIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]))}
              onPickPair={(pair: TablePair) => setTableIds(pair.tables.map((t) => t.id))}
              summary={`${dayLabel(when.date, today)}, ${formatClock(when.startMin)}–${formatClock(when.startMin + when.durationMin)} · ${guestCount(when.partySize)}`}
              loadError={sameDay ? null : otherError}
              onRetry={() => void loadOther(when.date)}
              error={error}
              prefillMiss={prefillMiss}
              friends={friendTables}
            />
          )}
          {step === 4 && created && details && guest && (
            <BookingStepDetails
              banner={{
                title: `${created.tables.length > 1 ? `Столы ${created.tables.map((t) => t.code).join(", ")} зарезервированы` : `Стол ${created.tables[0].code} зарезервирован`}`,
                line: `${dayLabel(created.date, today).replace(/^./, (c) => c.toUpperCase())}, ${formatClock(created.startMin)}–${formatClock(created.startMin + created.durationMin)} · ${guestCount(created.partySize)} · ${guestName(guest)}`,
              }}
              guest={guest}
              value={details}
              onChange={(patch) => setDetails((d) => (d ? { ...d, ...patch } : d))}
              startLabel={formatClock(created.startMin)}
              deposit={depositCalc > 0 ? {
                amount: depositCalc,
                note: vipTables.length === 1
                  ? `${formatRub(vipTables[0].vipHourPrice)}/ч × ${formatDuration(dayHours * 60)}`
                  : `цена часа VIP-столов × ${formatDuration(dayHours * 60)}`,
              } : null}
              event={event}
              error={error}
              hookahError={hookahTried ? hookahMissing : null}
            />
          )}
        </div>
      </EditDrawer>
      {dialog}
    </>
  );
}

/**
 * Шаги мастера под заголовком панели (DS «Форма в несколько шагов»): номер,
 * у пройденного — галочка, доступные шаги кликабельны. Номера с 1.
 */
export function WizardSteps({
  labels,
  label,
  current,
  isDone,
  canGo,
  onGo,
}: {
  labels: readonly string[];
  /** Подпись списка для скринридера: «Шаги брони». */
  label: string;
  current: number;
  isDone: (n: number) => boolean;
  canGo: (n: number) => boolean;
  onGo: (n: number) => void;
}) {
  return (
    <ol className="flex items-center gap-2" aria-label={label}>
      {labels.map((text, i) => {
        const n = i + 1;
        const done = isDone(n);
        const here = n === current;
        const clickable = !here && canGo(n);
        const inner = (
          <>
            <span
              className={cn(
                "flex size-[22px] items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground transition-colors duration-300",
                here && "bg-foreground text-background",
                done && !here && "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
              )}
            >
              {done && !here ? <Check className="size-3" strokeWidth={2.5} /> : n}
            </span>
            {/* На телефоне подписан только текущий шаг — четыре подписи не помещаются. */}
            <span className={cn(!here && "sr-only sm:not-sr-only")}>{text}</span>
          </>
        );
        return (
          // Пункт — сам элемент списка (без display: contents: часть браузеров тогда теряет
          // роль пункта); линия к шагу — внутри пункта и растягивает его.
          <li key={text} className={cn("flex items-center gap-2", i > 0 && "min-w-0 flex-1")}>
            {i > 0 && <span aria-hidden className="h-px min-w-3 flex-1 bg-border" />}
            {clickable ? (
              <button
                type="button"
                onClick={() => onGo(n)}
                className="flex items-center gap-2 whitespace-nowrap rounded-md text-[13px] font-medium text-muted-foreground transition-colors duration-200 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {inner}
              </button>
            ) : (
              <span
                aria-current={here ? "step" : undefined}
                className={cn("flex items-center gap-2 whitespace-nowrap text-[13px] font-medium text-muted-foreground", here && "text-foreground")}
              >
                {inner}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
