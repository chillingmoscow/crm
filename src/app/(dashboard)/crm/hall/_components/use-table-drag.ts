"use client";

import { Fragment, createElement, useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type DragEvent } from "react";
import { toast } from "sonner";
import { useConfirm } from "@/components/shared/confirm-dialog";
import { useSameParty } from "./use-same-party";
import { errorText } from "@/lib/actions/error-text";
import type { TableCardModel } from "@/lib/hall/card";
import { dragSource, dropTargets, pendingMoves, refusalText, withPending, type PendingMoves } from "@/lib/hall/drag";
import type { HallDayReservation } from "@/lib/hall/map";
import { cashierSeatQuestion } from "@/lib/hall/open-orders";
import { seatWarning, sharedAt } from "@/lib/hall/shared-seat";
import { formatClock } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { reservationCommand } from "./hall-actions";
import { useHall } from "./hall-context";
import { firstName, guestCount, type CardDrag, partyName } from "./table-card";
import { UNDO_TOAST_MS, useRequestKeys } from "./use-reservation-actions";

/** Тип данных переноса: чужое (файл, текст) карточка не принимает. */
const MIME = "application/sheerly-reservation";
/** Отказ базы держится на карточке, куда бросили, столько. */
const ERROR_MS = 5000;

type Dragging = { r: HallDayReservation; fromIds: string[] };

/** Мышь (точный указатель) или экран от 1024px (iPad в альбомной); телефоны — нет. */
const DRAG_QUERY = "(pointer: fine), (min-width: 1024px)";
const subscribeDrag = (onChange: () => void) => {
  const mql = window.matchMedia(DRAG_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
};
function useDragCapable(): boolean {
  return useSyncExternalStore(subscribeDrag, () => window.matchMedia(DRAG_QUERY).matches, () => false);
}

/** «Марина теперь за столом 5»; гость без резерва — «Гости теперь за столом 5». */
const who = (r: HallDayReservation) => (r.guest ? firstName(r.guest) : "Гости");

/**
 * Перетаскивание в виде «Столы»: карточку сидящих гостей или ближайшего
 * резерва (`dragSource`) бросают на другой стол. Сидящих — пересадка, ещё не
 * пришедших — смена стола резерва; обе — команда `move`, как «Пересадить» и
 * «Изменить» → стол. Пока тащат, столы, куда можно бросить (`dropTargets` —
 * правила «Пересадить»), в рамке, остальные гаснут; над столом — плашка
 * «Пересадить сюда» или почему нельзя. Без подтверждения: после броска —
 * уведомление с «Отменить» (обратный `move` на прежний стол: «Отменить» базы
 * пересадку не возвращает). Стол, к которому скоро придут по чужому резерву
 * («Скоро придут»), — янтарная рамка, и бросок сначала спрашивает подтверждение
 * (`dialog` — отрисовать в виде). Отказ базы — плашкой на карточке, куда бросили.
 *
 * Перенос оптимистичный: карточка сразу на новом столе (`occupancy` — брони с
 * неподтверждёнными переносами, вид строит карточки по ним), отказ базы
 * возвращает её назад. Данные после действия перечитывает `hall.apply`
 * (серверным действием, см. CLAUDE.md про запись адреса во время действия).
 * Наведение на карточку перерисовывает только её: плашку «куда бросить»
 * карточка показывает сама (`CardDrag.hover`). `enabled` — широкий экран и
 * право менять резервы; иначе карточки не тащатся. Кроме того, перетаскивание
 * только с мышью или на планшете (`useDragCapable`): телефон боком шире 768px,
 * но долгое нажатие там — прокрутка и просмотр, а не перенос.
 */
export function useTableDrag({ enabled: allowed, onDone }: { enabled: boolean; onDone: (tableId: string) => void }) {
  const hall = useHall();
  const capable = useDragCapable();
  const enabled = allowed && capable;
  const { requestFor, forget } = useRequestKeys();
  const { confirm, dialog } = useConfirm();
  const { ask: askSameParty, merge: mergeCash, dialog: sameDialog } = useSameParty();
  const [dragging, setDragging] = useState<Dragging | null>(null);
  const [pending, dispatch] = useReducer(pendingMoves, new Map() as PendingMoves);
  const [moving, setMoving] = useState<ReadonlySet<string>>(() => new Set());
  const [failed, setFailed] = useState<{ tableId: string; text: string } | null>(null);
  const active = useRef(false);
  const failTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(failTimer.current), []);

  const { day, nowMin } = hall;
  const occupancy = useMemo(() => withPending(hall.occupancy, pending), [hall.occupancy, pending]);
  // С сервера пришла другая ревизия брони — показанный перенос больше не нужен.
  useEffect(() => {
    dispatch({ type: "sync", rs: hall.occupancy });
  }, [hall.occupancy]);
  const verdicts = useMemo(
    () => (dragging
      ? dropTargets(day.tables, occupancy, dragging.r, nowMin, { console: dragging.r.wants.console !== null, vip: dragging.r.wants.vip })
      : null),
    [dragging, day.tables, occupancy, nowMin],
  );

  const end = useCallback(() => {
    active.current = false;
    setDragging(null);
  }, []);

  // Резерв изменили с другого устройства, пока его тащат (пересадили, закрыли): перенос прекращается.
  const live = dragging ? occupancy.find((x) => x.id === dragging.r.id) : undefined;
  useEffect(() => {
    if (!dragging) return;
    if (live && live.revision === dragging.r.revision) return;
    end();
  }, [dragging, live, end]);

  const fail = useCallback((tableId: string, text: string) => {
    window.clearTimeout(failTimer.current);
    setFailed({ tableId, text });
    failTimer.current = window.setTimeout(() => setFailed(null), ERROR_MS);
  }, []);

  const track = useCallback((id: string, on: boolean) => {
    setMoving((s) => {
      const next = new Set(s);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  /**
   * Перенос брони `r` (ревизии `revision`) на столы `tableIds`: экран показывает его сразу,
   * сервер подтверждает или отказывает. Отказ базы — бронь возвращается, текст — `onRefused`.
   * Нет ответа (связь оборвалась) — неизвестно, прошёл ли перенос: бронь возвращается туда,
   * где она по последним данным, день перечитывается, текст — `onLost`.
   */
  const send = useCallback(async (
    r: HallDayReservation, revision: number, tableIds: string[], key: string,
    onRefused: (text: string) => void, onLost: () => void,
  ): Promise<{ id: string; revision: number } | null> => {
    const base = hall.occupancy.find((x) => x.id === r.id)?.revision ?? revision;
    dispatch({ type: "start", id: r.id, base, tableIds });
    let result: Awaited<ReturnType<typeof reservationCommand>>;
    try {
      result = await reservationCommand("move", { id: r.id, revision, request: requestFor(key), input: { tableIds } });
    } catch {
      dispatch({ type: "fail", id: r.id });
      void hall.refresh();
      onLost();
      return null;
    }
    if (result.ok) dispatch({ type: "confirm", id: r.id, revision: result.data.revision });
    try {
      // Отказ — бросит ошибку с текстом базы; успех — перечитает день.
      const data = await hall.apply(result);
      forget(key);
      return data;
    } catch (e) {
      dispatch({ type: "fail", id: r.id });
      onRefused(errorText(e, "Не удалось сохранить резерв"));
      return null;
    }
  }, [hall, requestFor, forget]);

  /** Вернуть на прежний стол из уведомления. */
  const undo = useCallback(async (r: HallDayReservation, result: { id: string; revision: number }, from: HallTable[]) => {
    const ids = from.map((t) => t.id).sort();
    const key = `move:${r.id}:${result.revision}:${ids.join(",")}`;
    const seated = r.state === "seated";
    const lost = seated ? "Нет связи с сервером — проверьте, за каким столом гости" : "Нет связи с сервером — проверьте стол резерва";
    const data = await send(r, result.revision, ids, key, (text) => toast.error(text), () => toast.error(lost));
    if (!data) return;
    if (from[0]) onDone(from[0].id);
    toast.success(seated ? `${who(r)} снова за столом ${from.map((t) => t.code).join(", ")}` : "Резерв вернули на прежний стол");
  }, [send, onDone]);

  const move = useCallback(async (r: HallDayReservation, to: HallTable, join: readonly HallDayReservation[] = []) => {
    const from = day.tables.filter((t) => r.tableIds.includes(t.id));
    const key = `move:${r.id}:${r.revision}:${to.id}`;
    const seated = r.state === "seated";
    track(r.id, true);
    try {
      const result = await send(r, r.revision, [to.id], key, (text) => fail(to.id, text), () => fail(
        to.id,
        seated ? "Нет связи с сервером. Проверьте, за каким столом гости" : "Нет связи с сервером. Проверьте, на каком столе резерв",
      ));
      if (!result) return;
      // «Это они»: забрать посадку кассы на новом столе; «Отменить» — по ревизии после этого.
      let done = result;
      if (join.length) {
        try {
          const revision = await mergeCash(r.id, join);
          if (revision !== null) done = { ...result, revision };
        } catch (e) {
          toast.error(`Гости пересажены, но объединить с посадкой по кассе не удалось: ${errorText(e, "проверьте стол")}`);
        }
      }
      onDone(to.id);
      toast.success(seated ? `${who(r)} теперь за столом ${to.code}` : `Резерв перенесён на стол ${to.code}`, {
        duration: UNDO_TOAST_MS,
        action: { label: "Отменить", onClick: () => void undo(r, done, from) },
      });
    } finally {
      track(r.id, false);
    }
  }, [day.tables, send, onDone, undo, fail, track, mergeCash]);

  /** Пропсы перетаскивания для карточки стола `t` с моделью `model`. */
  const cardDrag = (t: HallTable, model: TableCardModel<HallDayReservation>): CardDrag | undefined => {
    if (!enabled) return undefined;
    const source = dragSource(model);
    const draggable = source !== null && !moving.has(source.id);
    const verdict = verdicts?.get(t.id);
    const isSource = dragging !== null && dragging.fromIds.includes(t.id);
    // Предупреждение: скоро чужой резерв или гостей подсадят к другой компании.
    const warn = verdict?.ok === true && (verdict.soon !== undefined || verdict.shared === true);
    const target = !dragging || !verdict || isSource ? null : verdict.ok ? (warn ? "soon" : "ok") : "refused";
    const seatedDrag = dragging?.r.state === "seated";
    let hover: CardDrag["hover"] = null;
    if (dragging && verdict && !isSource) {
      const text = verdict.ok
        // Без имени: «Пересадить Марина» не склоняется.
        ? seatedDrag ? `Пересадить за стол ${t.code}` : `Перенести резерв на стол ${t.code}`
        : refusalText(verdict);
      const notes = verdict.ok
        ? [verdict.soon ? `в ${formatClock(verdict.soon.startMin)} резерв` : verdict.shared ? "стол занят" : null, verdict.deposit ? "депозит пересчитается" : null].filter(Boolean)
        : [];
      if (text) hover = { tone: verdict.ok ? (warn ? "soon" : "ok") : "refused", text: [text, ...notes].join(", ") };
    }
    const overlay: CardDrag["overlay"] = !dragging && failed?.tableId === t.id ? { tone: "error", text: failed.text } : null;
    return {
      draggable,
      source: isSource,
      target,
      hover,
      overlay,
      onDragStart: (e: DragEvent<HTMLDivElement>) => {
        if (!source) return;
        e.dataTransfer.setData(MIME, source.id);
        e.dataTransfer.effectAllowed = "move";
        active.current = true;
        window.clearTimeout(failTimer.current);
        setFailed(null);
        // Состояние — после dragstart: правка DOM внутри обработчика портит снимок карточки в Chrome.
        const item = { r: source, fromIds: source.tableIds };
        window.setTimeout(() => {
          if (active.current) setDragging(item);
        }, 0);
      },
      onDragEnd: end,
      onDragOver: (e: DragEvent<HTMLDivElement>) => {
        if (!dragging || !e.dataTransfer.types.includes(MIME)) return;
        if (verdict?.ok) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
        }
      },
      onDrop: (e: DragEvent<HTMLDivElement>) => {
        e.preventDefault();
        const item = dragging;
        end();
        if (!item || e.dataTransfer.getData(MIME) !== item.r.id || !verdict?.ok) return;
        const r = occupancy.find((x) => x.id === item.r.id);
        if (!r || r.revision !== item.r.revision) {
          toast.info("Резерв изменили — посмотрите его ещё раз");
          return;
        }
        void (async () => {
          // На столе скоро чужой резерв или меняется депозит (VIP) — сначала спросить. Пока окно
          // открыто, стол могли занять: тогда откажет база, и отказ появится на карточке.
          const { soon, deposit } = verdict;
          const seated = r.state === "seated";
          // За новым столом посадка, записанная кассой, — «Это они же?»; о ней дальше не спрашиваем.
          const party = seated ? await askSameParty([t], "Пересадить", r.id) : { cash: [], same: false };
          if (!party) return;
          const asked = new Set(party.cash.map((x) => x.id));
          // Пересадка сидящих — это посадка сейчас: на столе открыт заказ на кассе — спросить.
          // Ждущих и перенос на другое время это не касается.
          // За столом уже сидят или он держит резерв — тоже (499).
          const there = seated
            ? seatWarning(
              [sharedAt(t, occupancy.filter((x) => !asked.has(x.id)), hall.nowMin, partyName, { excludeId: r.id, untilMin: r.startMin + r.durationMin })],
              asked.size ? null : cashierSeatQuestion([{ code: t.code, order: hall.cashier.get(t.id) }], hall.day.timezone, "пересадить"),
              "пересадить",
            )
            : null;
          if (soon || deposit || there) {
            const lines = [
              there?.description.replace(" Всё равно пересадить?", ""),
              // Про резерв стола уже сказано в `there`.
              soon && !there ? `За столом ${t.code} в ${formatClock(soon.startMin)} резерв: ${soon.guest ? `${firstName(soon.guest)}, ${guestCount(soon.partySize)}` : guestCount(soon.partySize)}.` : null,
              deposit ? (t.isVip ? "Стол VIP: депозит пересчитается." : "Стол не VIP: депозит пересчитается.") : null,
            ].filter(Boolean);
            const ok = await confirm({
              tone: "warning",
              title: seated ? `Пересадить за стол ${t.code}?` : `Перенести резерв на стол ${t.code}?`,
              description: lines.join(" "),
              confirmLabel: seated ? "Пересадить" : "Перенести",
            });
            if (!ok) return;
          }
          await move(r, t, party.same ? party.cash : []);
        })();
      },
    };
  };

  return { cardDrag, dragging: dragging !== null, dialog: createElement(Fragment, null, dialog, sameDialog), occupancy };
}
