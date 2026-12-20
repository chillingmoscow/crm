"use client";

import { Fragment, createElement, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { useConfirm } from "@/components/shared/confirm-dialog";
import { errorText } from "@/lib/actions/error-text";
import { shiftDayMinutes } from "@/lib/hall/booking";
import { mergeChoices, ownWalkInsAt } from "@/lib/hall/cash-seating";
import { changedSince } from "@/lib/hall/live-reservation";
import type { HallDayReservation } from "@/lib/hall/map";
import { cashierSeatQuestion } from "@/lib/hall/open-orders";
import { seatWarning, sharedAt } from "@/lib/hall/shared-seat";
import { lateNeedsChoice } from "@/lib/hall/status";
import { reopenQuestion } from "@/lib/hall/status-choices";
import { formatClock } from "@/lib/hall/time";
import { randomUuid } from "@/lib/hall/uuid";
import type { HallTable } from "@/lib/hall/types";
import { cashSplit, reopenReservation, reservationCommand } from "./hall-actions";
import { useHall } from "./hall-context";
import type { SeatedResult } from "./seat-popover";
import { firstName, partyName } from "./table-card";
import { useSameParty } from "./use-same-party";

/** «Отменить» в уведомлении: база разрешает вернуть своё действие 5 минут, кнопка живёт 15 с. */
export const UNDO_TOAST_MS = 15_000;

/** Один порог для всех действий «Зала» (кнопки, окна, ссылка `?create=reservation`): уже — только просмотр. */
const WIDE_QUERY = "(min-width: 768px)";
const subscribeWide = (onChange: () => void) => {
  const mql = window.matchMedia(WIDE_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
};

/**
 * Широкий экран (≥ 768px), где в видах «Зала» есть действия. До гидратации и
 * на сервере — false: тап на телефоне до запуска эффектов ничего не откроет.
 */
export function useWideScreen(): boolean {
  return useSyncExternalStore(subscribeWide, isWideScreen, () => false);
}

/** Широкий ли экран сейчас — для эффектов, которым нельзя ждать гидратации `useWideScreen`. */
export function isWideScreen(): boolean {
  return typeof window !== "undefined" && window.matchMedia(WIDE_QUERY).matches;
}

/** Что отменяет «Отменить» в уведомлении. */
export type UndoWhat = "seat" | "finish" | "cancel" | "no_show";
const UNDO_TEXT: Record<UndoWhat, { done: string; failed: string }> = {
  seat: { done: "Посадка отменена", failed: "Не удалось отменить посадку" },
  finish: { done: "Гости снова за столом", failed: "Не удалось вернуть гостей за стол" },
  cancel: { done: "Резерв восстановлен", failed: "Не удалось вернуть резерв" },
  no_show: { done: "Неявка отменена, резерв снова ждёт гостей", failed: "Не удалось отменить неявку" },
};

/** «за столом 3» / «за столами 3, 4» — для уведомлений. */
const tablesText = (tables: HallTable[]) =>
  tables.length > 1 ? `столами ${tables.map((t) => t.code).join(", ")}` : `столом ${tables[0]?.code ?? ""}`;

/**
 * Вопрос «Пришли» при опоздании больше 15 минут (`lateNeedsChoice`): «Опоздали
 * на N мин» или «Пришли вовремя, отмечаю позже». Окно — `LateArrivalDialog`.
 */
export type LateAsk = {
  r: HallDayReservation;
  /** Опоздание по часам экрана — для вопроса; записывает своё база. */
  lateMin: number;
  busy: boolean;
  choose: (late: boolean) => void;
  cancel: () => void;
};

/**
 * Ключи запросов команд брони: один и тот же ключ на одно и то же действие
 * (`action:id:revision[:ввод]`) — повтор после ошибки сети база узнаёт. `forget`
 * — после успеха. `initial` и `snapshot` — для черновика формы на время выкатки:
 * после перезагрузки повтор уходит с теми же ключами.
 */
export function useRequestKeys(initial?: Record<string, string>) {
  const requests = useRef<Map<string, string> | null>(null);
  if (requests.current === null) requests.current = new Map(Object.entries(initial ?? {}));
  const requestFor = useCallback((key: string) => {
    const map = requests.current!;
    let request = map.get(key);
    if (!request) {
      request = randomUuid();
      map.set(key, request);
    }
    return request;
  }, []);
  const forget = useCallback((key: string) => void requests.current!.delete(key), []);
  const snapshot = useCallback(() => Object.fromEntries(requests.current!), []);
  /** Ключи из черновика — после того как форма уже открыта (правка резерва). */
  const adopt = useCallback((keys: Record<string, string>) => {
    for (const [k, v] of Object.entries(keys)) requests.current!.set(k, v);
  }, []);
  return { requestFor, forget, snapshot, adopt };
}

/**
 * «Пришли», «Закрыть стол» и «Отменить» из уведомления — общие для видов
 * «Столы», «Резервы» и мини-карточки брони. «Пришли» при опоздании больше 15
 * минут спрашивает хостес (`lateAsk` — отрисуйте `LateArrivalDialog`), ответ —
 * одним нажатием: до 15 минут опоздания нет, а «Пришли» могли нажать позже.
 *
 * Ключ запроса на действие с бронью (действие + бронь + ревизия) живёт в
 * `requestFor`: повтор после сетевой ошибки уходит с тем же ключом, и база
 * вернёт прежний результат, а не «бронь изменилась». После успеха ключ
 * забывается. `onDone(tableId)` — подсветить стол после действия. Отказ
 * базы — уведомлением; `onError` (мини-карточка) показывает его на месте.
 * Действие возвращает true, если прошло. «Пришли» за стол, где открыт заказ на кассе
 * Quick Resto, сначала спрашивает («Всё равно посадить?», а за стол с посадкой, записанной
 * кассой, — «Это они же?») — отрисуйте `cashierDialog`.
 */
export function useReservationActions({ onDone }: { onDone?: (tableId: string) => void } = {}) {
  const hall = useHall();
  // Брони, у которых сейчас идёт «Пришли» или «Закрыть стол»: у каждой своя кнопка, и
  // действие у одного стола не глушит другой (повтор той же брони — пропускается).
  const [arriving, setArriving] = useState<ReadonlySet<string>>(() => new Set());
  const inFlight = useRef(new Set<string>());
  const track = useCallback((id: string, on: boolean) => {
    if (on) inFlight.current.add(id);
    else inFlight.current.delete(id);
    setArriving(new Set(inFlight.current));
  }, []);
  const { requestFor, forget } = useRequestKeys();
  const sameParty = useSameParty();
  const { ask: askSameParty, merge: mergeCash } = sameParty;

  /** «Отменить» в уведомлении: вернуть посадку, закрытие стола, отмену брони или неявку (`revert`). */
  const undo = useCallback(async (result: SeatedResult, tableId: string | null, what: UndoWhat = "seat") => {
    const key = `revert:${result.id}:${result.revision}`;
    try {
      await hall.apply(await reservationCommand("revert", {
        id: result.id, revision: result.revision, request: requestFor(key), input: {},
      }));
      forget(key);
      if (tableId) {
        hall.flashTable(tableId);
        onDone?.(tableId);
      }
      toast.success(UNDO_TEXT[what].done);
    } catch (e) {
      toast.error(errorText(e, UNDO_TEXT[what].failed));
    }
  }, [hall, onDone, requestFor, forget]);

  /**
   * Посадка брони: `late` — выбор хостес при опоздании больше 15 минут; `join` — посадки,
   * записанные кассой, которые «они же» (объединяются после посадки).
   */
  const seat = useCallback(async (
    r: HallDayReservation, tables: HallTable[], onError: ((text: string) => void) | undefined, late: boolean | undefined,
    join: readonly HallDayReservation[] = [], auto: readonly HallDayReservation[] = [],
  ) => {
    if (inFlight.current.has(r.id)) return false;
    track(r.id, true);
    const key = `seat:${r.id}:${r.revision}${late === undefined ? "" : `:${late}`}`;
    const flashId = tables[0]?.id ?? r.tableIds[0];
    try {
      const result = await hall.apply(await reservationCommand("seat", {
        id: r.id, revision: r.revision, request: requestFor(key), input: late === undefined ? {} : { late },
      }));
      forget(key);
      // «Отменить» — по ревизии после объединения с посадкой кассы.
      let done: SeatedResult = result;
      if (join.length) {
        const revision = await mergeCash(r.id, join, auto);
        if (revision !== null) done = { ...result, revision };
      }
      if (flashId) hall.flashTable(flashId);
      onDone?.(flashId);
      // Опоздание — то, что записала база (её «сейчас»), а не часы экрана; не записано — ни слова о нём.
      const lateMin = result.lateMin ?? 0;
      toast.success(
        `${firstName(r.guest)} за ${tablesText(tables)}${lateMin > 0 ? ` · опоздание ${lateMin} мин записано в историю` : ""}`,
        { duration: UNDO_TOAST_MS, action: { label: "Отменить", onClick: () => void undo(done, flashId) } },
      );
      return true;
    } catch (e) {
      const text = errorText(e, "Не удалось отметить приход");
      if (onError) onError(text);
      else toast.error(text);
      return false;
    } finally {
      track(r.id, false);
    }
  }, [track, hall, onDone, undo, requestFor, forget, mergeCash]);

  // Открытый вопрос об опоздании и чем закончить ожидание `arrive`.
  const [asking, setAsking] = useState<{ r: HallDayReservation; tables: HallTable[]; onError?: (text: string) => void; lateMin: number } | null>(null);
  const [askBusy, setAskBusy] = useState(false);
  // Флаг в ref: двойной клик по ответу приходит раньше перерисовки, и второй вызов
  // видел бы прежнее «не занято» — закрыл бы окно, пока посадка идёт.
  const askBusyRef = useRef(false);
  const settle = useRef<((ok: boolean) => void) | null>(null);

  /**
   * «Пришли»: резерв → «сидят», уведомление с опозданием и «Отменить». Опоздание
   * больше 15 минут — вопрос хостес, ответ одним нажатием (`LateArrivalDialog`);
   * промис ждёт её ответа (закрыли окно — false).
   */
  const { confirm, dialog: cashierDialog } = useConfirm();
  const cashierAsking = useRef(false);
  const occupancyRef = useRef(hall.occupancy);
  occupancyRef.current = hall.occupancy;
  const arrive = useCallback(async (r: HallDayReservation, tables: HallTable[], onError?: (text: string) => void) => {
    if (inFlight.current.has(r.id) || settle.current || cashierAsking.current) return false;
    // «Сейчас» в минутах сегодняшнего дня: действие из «Списка» за период начинается на другом дне.
    const now = shiftDayMinutes(hall.nowMin, hall.day.businessDate, hall.today);
    // Время резерва вышло — база не посадит; говорим сразу, а не после вопросов.
    if (now >= r.startMin + r.durationMin) {
      const text = "Время резерва уже закончилось — продлите его через «Изменить»";
      if (onError) onError(text);
      else toast.error(text);
      return false;
    }
    cashierAsking.current = true;
    let join: readonly HallDayReservation[] = [];
    let auto: readonly HallDayReservation[] = [];
    try {
      // Посадки кассы с тем же гостем или без гостя — это пришедшие по резерву: объединяются сами.
      const own = ownWalkInsAt(hall.occupancy, r, tables.map((t) => t.id));
      // За столом другая посадка, записанная кассой, — «Это они же?»; о ней дальше не спрашиваем.
      const party = await askSameParty(tables, "Посадить", r.id, own);
      if (!party) return false;
      join = party.same ? [...own, ...party.cash] : own;
      auto = own;
      const asked = new Set([...own, ...party.cash].map((x) => x.id));
      const askedTables = new Set([...own, ...party.cash].flatMap((x) => x.tableIds));
      const rest = hall.occupancy.filter((x) => !asked.has(x.id));
      // Стол занят другой компанией, держит резерв или открыт заказ на кассе — посадка после «Посадить».
      const question = seatWarning(
        tables.map((t) => sharedAt(t, rest, hall.nowMin, partyName, { excludeId: r.id, untilMin: r.startMin + r.durationMin })),
        cashierSeatQuestion(
          tables.map((t) => ({ code: t.code, order: askedTables.has(t.id) ? undefined : hall.cashier.get(t.id) })), hall.day.timezone,
        ),
      );
      if (question && !(await confirm({ tone: "warning", ...question, confirmLabel: "Посадить" }))) return false;
    } finally {
      cashierAsking.current = false;
    }
    // Пока был открыт вопрос, резерв мог измениться: касса сажает гостей сама.
    const since = changedSince(r, occupancyRef.current);
    if (since.kind === "seated") {
      toast.success("Гости уже отмечены пришедшими");
      return true;
    }
    if (since.kind === "changed") {
      toast.info("Резерв изменили — посмотрите его ещё раз");
      return false;
    }
    r = since.r;
    // Они уже сидят по кассе — приход по ней, опоздание не спрашиваем и не пишем.
    if (join.length) return seat(r, tables, onError, false, join, auto);
    const lateMin = Math.max(0, now - r.startMin);
    if (!lateNeedsChoice(lateMin)) return seat(r, tables, onError, undefined);
    return new Promise<boolean>((resolve) => {
      settle.current = resolve;
      setAsking({ r, tables, onError, lateMin });
    });
  }, [hall.nowMin, hall.today, hall.day.businessDate, hall.occupancy, hall.cashier, hall.day.timezone, askSameParty, confirm, seat]);

  const finishAsk = useCallback((ok: boolean) => {
    settle.current?.(ok);
    settle.current = null;
    setAsking(null);
  }, []);
  // Бронь изменили, пока открыт вопрос (посадили, отменили, перенесли с другого
  // устройства): окно закрывается, как окно отмены брони, — ответ ушёл бы не к той брони.
  const askedLive = asking ? hall.occupancy.find((x) => x.id === asking.r.id) ?? null : null;
  useEffect(() => {
    if (!asking || askBusyRef.current) return;
    if (askedLive && askedLive.revision === asking.r.revision && askedLive.state === "booked") return;
    finishAsk(false);
    toast.info(askedLive?.state === "booked" ? "Резерв изменили — посмотрите его ещё раз" : "Резерв уже в другом состоянии");
  }, [asking, askedLive, finishAsk]);
  const lateAsk: LateAsk | null = asking && {
    r: asking.r,
    lateMin: asking.lateMin,
    busy: askBusy,
    choose: (late: boolean) => {
      if (askBusyRef.current) return;
      askBusyRef.current = true;
      setAskBusy(true);
      void seat(asking.r, asking.tables, asking.onError, late).then((ok) => {
        askBusyRef.current = false;
        setAskBusy(false);
        finishAsk(ok);
      });
    },
    cancel: () => {
      if (!askBusyRef.current) finishAsk(false);
    },
  };

  /**
   * «Закрыть стол»: сидят → ушли, уведомление «Стол N свободен» с «Отменить».
   * `left` — стол прошедшего дня закрывают задним числом: время ухода (минуты
   * того дня для уведомления и момент для базы); ключ запроса — с ним.
   */
  const finish = useCallback(async (
    r: HallDayReservation, tables: HallTable[], onError?: (text: string) => void, left?: { min: number; at: string },
  ) => {
    if (inFlight.current.has(r.id)) return false;
    track(r.id, true);
    const key = `finish:${r.id}:${r.revision}${left ? `:${left.at}` : ""}`;
    const flashId = tables[0]?.id ?? r.tableIds[0];
    try {
      const result = await hall.apply(await reservationCommand("finish", {
        id: r.id, revision: r.revision, request: requestFor(key), input: left ? { finishedAt: left.at } : {},
      }));
      forget(key);
      // Стол освободился — зелёная вспышка (посадка и возврат — синие).
      if (flashId) hall.flashTable(flashId, "success");
      onDone?.(flashId);
      const codes = tables.map((t) => t.code).join(", ");
      const text = left
        ? `${tables.length > 1 ? `Столы ${codes} закрыты` : `Стол ${codes} закрыт`} · ушли в ${formatClock(left.min)}`
        : tables.length > 1 ? `Столы ${codes} свободны` : `Стол ${codes} свободен`;
      toast.success(text, {
        duration: UNDO_TOAST_MS,
        action: { label: "Отменить", onClick: () => void undo(result, flashId, "finish") },
      });
      return true;
    } catch (e) {
      const text = errorText(e, "Не удалось закрыть стол");
      if (onError) onError(text);
      else toast.error(text);
      return false;
    } finally {
      track(r.id, false);
    }
  }, [track, hall, onDone, undo, requestFor, forget]);

  /** «Это другие гости» у прихода, отмеченного кассой: резерв возвращается в «Ждём». */
  const otherGuests = useCallback(async (r: HallDayReservation, tables: HallTable[], onError?: (text: string) => void) => {
    if (inFlight.current.has(r.id) || cashierAsking.current) return false;
    cashierAsking.current = true;
    const ok = await confirm({
      tone: "warning", title: "Это другие гости?",
      description: `Резерв вернётся в «Ждём», а гости за ${tablesText(tables)} останутся отдельной посадкой без резерва.`,
      confirmLabel: "Это другие гости",
    });
    cashierAsking.current = false;
    if (!ok) return false;
    track(r.id, true);
    try {
      await hall.apply(await cashSplit(r.id, r.revision));
      if (tables[0]) hall.flashTable(tables[0].id);
      toast.success("Резерв снова ждёт гостей");
      return true;
    } catch (e) {
      const text = errorText(e, "Не удалось вернуть резерв в «Ждём»");
      if (onError) onError(text);
      else toast.error(text);
      return false;
    } finally {
      track(r.id, false);
    }
  }, [confirm, track, hall]);

  /**
   * «Объединить» у задвоенных записей одного стола: `absorbed` входит в `keep` — чеки, гости и
   * время прихода переезжают, отдельной записи не остаётся.
   */
  const mergeRecords = useCallback(async (keep: HallDayReservation, absorbed: HallDayReservation) => {
    if (inFlight.current.has(keep.id) || cashierAsking.current) return false;
    cashierAsking.current = true;
    const name = (r: HallDayReservation) => `«${r.guest?.name ?? "Гость не указан"}» с ${formatClock(r.arrivedMin ?? r.startMin)}`;
    const ok = await confirm({
      tone: "warning", title: "Объединить записи?",
      description: `Запись ${name(absorbed)} войдёт в запись ${name(keep)}: чеки, гости и время прихода перейдут к ней. Разъединить обратно нельзя.`,
      confirmLabel: "Объединить",
    });
    cashierAsking.current = false;
    if (!ok) return false;
    track(keep.id, true);
    try {
      if (await mergeCash(keep.id, [absorbed]) === null) return false;
      const tableId = absorbed.tableIds[0];
      if (tableId) hall.flashTable(tableId);
      toast.success("Записи объединены");
      return true;
    } finally {
      track(keep.id, false);
    }
  }, [confirm, track, hall, mergeCash]);

  /**
   * Шаг назад из выпадашки статуса (`crm_reservation_reopen`): сидят → ждём («Пришли» по ошибке),
   * ушли → сидят, отменён / не пришли → ждём. В любое время сегодня, не только своё действие за
   * 5 минут, как «Отменить» в уведомлении. Перед шагом — подтверждение.
   */
  const reopen = useCallback(async (r: HallDayReservation, tables: HallTable[], onError?: (text: string) => void) => {
    const target = r.state === "finished" ? "seated" : "booked";
    if (inFlight.current.has(r.id) || cashierAsking.current) return false;
    cashierAsking.current = true;
    const q = reopenQuestion(r.state, tables.map((t) => t.code));
    const ok = await confirm({ tone: "warning", ...q });
    cashierAsking.current = false;
    if (!ok) return false;
    track(r.id, true);
    const key = `reopen:${r.id}:${r.revision}:${target}`;
    try {
      await hall.apply(await reopenReservation(r.id, r.revision, target, requestFor(key)));
      forget(key);
      if (tables[0]) hall.flashTable(tables[0].id);
      toast.success(target === "seated" ? `${firstName(r.guest)} снова за ${tablesText(tables)}` : "Резерв снова ждёт гостей");
      return true;
    } catch (e) {
      const text = errorText(e, "Не удалось исправить статус резерва");
      if (onError) onError(text);
      else toast.error(text);
      return false;
    } finally {
      track(r.id, false);
    }
  }, [confirm, track, hall, requestFor, forget]);

  /** Действия «Объединить» резерва — для меню и карточки; объединять нечего — пусто. */
  const mergeActions = useCallback((r: HallDayReservation) => {
    const choices = mergeChoices(r, hall.occupancy.filter((x) => !x.carriedFrom));
    return choices.map(({ keep, absorbed }) => {
      const other = keep.id === r.id ? absorbed : keep;
      return {
        key: other.id,
        label: choices.length === 1 ? "Объединить записи" : `Объединить с записью с ${formatClock(other.arrivedMin ?? other.startMin)}`,
        run: () => mergeRecords(keep, absorbed),
      };
    });
  }, [hall.occupancy, mergeRecords]);

  return {
    arriving, arrive, lateAsk, finish, otherGuests, mergeActions, reopen, undo, requestFor, forget,
    cashierDialog: createElement(Fragment, null, cashierDialog, sameParty.dialog),
  };
}
