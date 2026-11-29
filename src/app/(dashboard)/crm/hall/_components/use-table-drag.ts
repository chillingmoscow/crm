"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { toast } from "sonner";
import { useConfirm } from "@/components/shared/confirm-dialog";
import { errorText } from "@/lib/actions/error-text";
import type { TableCardModel } from "@/lib/hall/card";
import { dragSource, dropTargets, refusalText, withPending, type PendingMove } from "@/lib/hall/drag";
import type { HallDayReservation } from "@/lib/hall/map";
import { formatClock } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { reservationCommand } from "./hall-actions";
import { useHall } from "./hall-context";
import { firstName, guestCount, type CardDrag } from "./table-card";
import { UNDO_TOAST_MS, useRequestKeys } from "./use-reservation-actions";

/** Тип данных переноса: чужое (файл, текст) карточка не принимает. */
const MIME = "application/sheerly-reservation";
/** Отказ базы держится на карточке, куда бросили, столько. */
const ERROR_MS = 5000;

type Dragging = { r: HallDayReservation; fromIds: string[] };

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
 * право менять резервы; иначе карточки не тащатся.
 */
export function useTableDrag({ enabled, onDone }: { enabled: boolean; onDone: (tableId: string) => void }) {
  const hall = useHall();
  const { requestFor, forget } = useRequestKeys();
  const { confirm, dialog } = useConfirm();
  const [dragging, setDragging] = useState<Dragging | null>(null);
  const [pending, setPending] = useState<ReadonlyMap<string, PendingMove>>(() => new Map());
  const [moving, setMoving] = useState<ReadonlySet<string>>(() => new Set());
  const [failed, setFailed] = useState<{ tableId: string; text: string } | null>(null);
  const active = useRef(false);
  const failTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(failTimer.current), []);

  const { day, nowMin } = hall;
  const occupancy = useMemo(() => withPending(hall.occupancy, pending), [hall.occupancy, pending]);
  // С сервера пришла другая ревизия брони — неподтверждённый перенос больше не нужен.
  useEffect(() => {
    if (pending.size === 0) return;
    const stale = [...pending].filter(([id, p]) => hall.occupancy.find((x) => x.id === id)?.revision !== p.revision);
    if (stale.length) setPending((m) => drop(m, stale.map(([id]) => id)));
  }, [hall.occupancy, pending]);
  const verdicts = useMemo(
    () => (dragging ? dropTargets(day.tables, occupancy, dragging.r, nowMin) : null),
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

  const show = useCallback((id: string, p: PendingMove | null) => {
    setPending((m) => (p ? new Map(m).set(id, p) : drop(m, [id])));
  }, []);

  /** Вернуть на прежний стол из уведомления. */
  const undo = useCallback(async (r: HallDayReservation, result: { id: string; revision: number }, from: HallTable[]) => {
    const ids = from.map((t) => t.id).sort();
    const key = `move:${r.id}:${result.revision}:${ids.join(",")}`;
    const seated = r.state === "seated";
    show(r.id, { revision: result.revision, tableIds: ids });
    try {
      await hall.apply(await reservationCommand("move", { id: r.id, revision: result.revision, request: requestFor(key), input: { tableIds: ids } }));
      forget(key);
      if (from[0]) onDone(from[0].id);
      toast.success(seated ? `${firstName(r.guest)} снова за столом ${from.map((t) => t.code).join(", ")}` : "Резерв вернули на прежний стол");
    } catch (e) {
      show(r.id, null);
      toast.error(errorText(e, seated ? "Не удалось вернуть гостей за прежний стол" : "Не удалось вернуть резерв на прежний стол"));
    }
  }, [hall, onDone, requestFor, forget, show]);

  const move = useCallback(async (r: HallDayReservation, to: HallTable) => {
    const from = day.tables.filter((t) => r.tableIds.includes(t.id));
    const key = `move:${r.id}:${r.revision}:${to.id}`;
    const seated = r.state === "seated";
    track(r.id, true);
    show(r.id, { revision: r.revision, tableIds: [to.id] });
    try {
      const result = await hall.apply(await reservationCommand("move", { id: r.id, revision: r.revision, request: requestFor(key), input: { tableIds: [to.id] } }));
      forget(key);
      onDone(to.id);
      toast.success(seated ? `${firstName(r.guest)} теперь за столом ${to.code}` : `Резерв перенесён на стол ${to.code}`, {
        duration: UNDO_TOAST_MS,
        action: { label: "Отменить", onClick: () => void undo(r, result, from) },
      });
    } catch (e) {
      show(r.id, null);
      fail(to.id, errorText(e, seated ? "Не удалось пересадить. Проверьте соединение и повторите" : "Не удалось перенести резерв. Проверьте соединение и повторите"));
    } finally {
      track(r.id, false);
    }
  }, [day.tables, hall, requestFor, forget, onDone, undo, fail, track, show]);

  /** Пропсы перетаскивания для карточки стола `t` с моделью `model`. */
  const cardDrag = (t: HallTable, model: TableCardModel<HallDayReservation>): CardDrag | undefined => {
    if (!enabled) return undefined;
    const source = dragSource(model);
    const draggable = source !== null && !moving.has(source.id);
    const verdict = verdicts?.get(t.id);
    const isSource = dragging !== null && dragging.fromIds.includes(t.id);
    const target = !dragging || !verdict || isSource ? null : verdict.ok ? (verdict.soon ? "soon" : "ok") : "refused";
    let hover: CardDrag["hover"] = null;
    if (dragging && verdict && !isSource) {
      const text = verdict.ok
        // Без имени: «Пересадить Марина» не склоняется.
        ? dragging.r.state === "seated" ? `Пересадить за стол ${t.code}` : `Перенести резерв на стол ${t.code}`
        : refusalText(verdict);
      const soonText = verdict.ok && verdict.soon
        ? ` · в ${formatClock(verdict.soon.startMin)} резерв`
        : "";
      if (text) hover = { tone: verdict.ok ? (verdict.soon ? "soon" : "ok") : "refused", text: text + soonText };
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
          // На столе скоро чужой резерв — сначала спросить. Пока окно открыто, стол могли занять:
          // тогда откажет база, и отказ появится на карточке.
          const soon = verdict.soon;
          if (soon) {
            const seated = r.state === "seated";
            const who = soon.guest ? `${firstName(soon.guest)}, ${guestCount(soon.partySize)}` : guestCount(soon.partySize);
            const ok = await confirm({
              tone: "warning",
              title: seated ? `Пересадить за стол ${t.code}?` : `Перенести резерв на стол ${t.code}?`,
              description: `За столом ${t.code} в ${formatClock(soon.startMin)} резерв: ${who}.`,
              confirmLabel: seated ? "Пересадить" : "Перенести",
            });
            if (!ok) return;
          }
          await move(r, t);
        })();
      },
    };
  };

  return { cardDrag, dragging: dragging !== null, dialog, occupancy };
}

function drop(m: ReadonlyMap<string, PendingMove>, ids: string[]): ReadonlyMap<string, PendingMove> {
  if (!ids.some((id) => m.has(id))) return m;
  const next = new Map(m);
  for (const id of ids) next.delete(id);
  return next;
}
