"use client";

import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { errorText } from "@/lib/actions/error-text";
import type { HallDayReservation } from "@/lib/hall/map";
import { lateness } from "@/lib/hall/status";
import type { HallTable } from "@/lib/hall/types";
import { reservationCommand } from "./hall-actions";
import { useHall } from "./hall-context";
import type { SeatedResult } from "./seat-popover";
import { firstName } from "./table-card";

/** «Отменить» в уведомлении: база разрешает вернуть своё действие 5 минут, кнопка живёт 15 с. */
export const UNDO_TOAST_MS = 15_000;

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
  return useSyncExternalStore(subscribeWide, () => window.matchMedia(WIDE_QUERY).matches, () => false);
}

/** «за столом 3» / «за столами 3, 4» — для уведомлений. */
const tablesText = (tables: HallTable[]) =>
  tables.length > 1 ? `столами ${tables.map((t) => t.code).join(", ")}` : `столом ${tables[0]?.code ?? ""}`;

/**
 * Ключи запросов команд брони: один и тот же ключ на одно и то же действие
 * (`action:id:revision[:ввод]`) — повтор после ошибки сети база узнаёт. `forget`
 * — после успеха.
 */
export function useRequestKeys() {
  const requests = useRef(new Map<string, string>());
  const requestFor = useCallback((key: string) => {
    let request = requests.current.get(key);
    if (!request) {
      request = crypto.randomUUID();
      requests.current.set(key, request);
    }
    return request;
  }, []);
  const forget = useCallback((key: string) => void requests.current.delete(key), []);
  return { requestFor, forget };
}

/**
 * «Пришли», «Закрыть стол» и «Отменить» из уведомления — общие для видов
 * «Столы», «Резервы» и мини-карточки брони.
 *
 * Ключ запроса на действие с бронью (действие + бронь + ревизия) живёт в
 * `requestFor`: повтор после сетевой ошибки уходит с тем же ключом, и база
 * вернёт прежний результат, а не «бронь изменилась». После успеха ключ
 * забывается. `onDone(tableId)` — подсветить стол после действия. Отказ
 * базы — уведомлением; `onError` (мини-карточка) показывает его на месте.
 * Действие возвращает true, если прошло.
 */
export function useReservationActions({ onDone }: { onDone?: (tableId: string) => void } = {}) {
  const hall = useHall();
  const [arriving, setArriving] = useState<string | null>(null);
  const { requestFor, forget } = useRequestKeys();

  /** «Отменить» в уведомлении: вернуть посадку или закрытие стола (`revert`). */
  const undo = useCallback(async (result: SeatedResult, tableId: string, what: "seat" | "finish" = "seat") => {
    const key = `revert:${result.id}:${result.revision}`;
    try {
      await hall.apply(await reservationCommand("revert", {
        id: result.id, revision: result.revision, request: requestFor(key), input: {},
      }));
      forget(key);
      onDone?.(tableId);
      toast.success(what === "finish" ? "Гости снова за столом" : "Посадка отменена");
    } catch (e) {
      toast.error(errorText(e, what === "finish" ? "Не удалось вернуть гостей за стол" : "Не удалось отменить посадку"));
    }
  }, [hall, onDone, requestFor, forget]);

  /** «Пришли»: бронь → «сидят», уведомление с опозданием и «Отменить». */
  const arrive = useCallback(async (r: HallDayReservation, tables: HallTable[], onError?: (text: string) => void) => {
    if (arriving) return false;
    setArriving(r.id);
    const late = lateness(r.startMin, hall.nowMin, r.channel);
    const key = `seat:${r.id}:${r.revision}`;
    const flashId = tables[0]?.id ?? r.tableIds[0];
    try {
      const result = await hall.apply(await reservationCommand("seat", {
        id: r.id, revision: r.revision, request: requestFor(key), input: {},
      }));
      forget(key);
      onDone?.(flashId);
      toast.success(
        `${firstName(r.guest)} за ${tablesText(tables)}${late > 0 ? ` · опоздание ${late} мин записано в историю` : ""}`,
        { duration: UNDO_TOAST_MS, action: { label: "Отменить", onClick: () => void undo(result, flashId) } },
      );
      return true;
    } catch (e) {
      const text = errorText(e, "Не удалось отметить приход");
      if (onError) onError(text);
      else toast.error(text);
      return false;
    } finally {
      setArriving(null);
    }
  }, [arriving, hall, onDone, undo, requestFor, forget]);

  /** «Закрыть стол»: сидят → ушли, уведомление «Стол N свободен» с «Отменить». */
  const finish = useCallback(async (r: HallDayReservation, tables: HallTable[], onError?: (text: string) => void) => {
    if (arriving) return false;
    setArriving(r.id);
    const key = `finish:${r.id}:${r.revision}`;
    const flashId = tables[0]?.id ?? r.tableIds[0];
    try {
      const result = await hall.apply(await reservationCommand("finish", {
        id: r.id, revision: r.revision, request: requestFor(key), input: {},
      }));
      forget(key);
      onDone?.(flashId);
      const codes = tables.map((t) => t.code).join(", ");
      toast.success(tables.length > 1 ? `Столы ${codes} свободны` : `Стол ${codes} свободен`, {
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
      setArriving(null);
    }
  }, [arriving, hall, onDone, undo, requestFor, forget]);

  return { arriving, arrive, finish, undo, requestFor, forget };
}
