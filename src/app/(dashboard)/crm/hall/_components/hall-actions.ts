import * as server from "../actions";

/**
 * Действия «Зала» для клиента — те же server actions, но со счётчиком
 * незавершённых вызовов.
 *
 * Зачем: смена параметров адреса (`?view=`, `?date=`, `?hall=`) идёт через
 * `history.replaceState`, а Next 15 превращает его в ACTION_RESTORE. Он делит
 * очередь с серверными действиями и отбрасывает незавершённое (его обещание
 * может не завершиться никогда — бронь «зависает»). Поэтому `HallClient`
 * пишет адрес только когда действий в полёте нет (`whenActionsIdle`), а экран
 * переключается сразу — по своему состоянию. И поэтому панель брони не зовёт
 * сервер в момент открытия (гость по ссылке ищется в `page.tsx`, точки
 * календаря — только при раскрытом календаре): открытие по ссылке совпадает с
 * чисткой адреса. Компоненты «Зала» берут действия отсюда, не из `../actions`.
 */

let pending = 0;
const waiters = new Set<() => void>();

function settle() {
  if (pending > 0) return;
  for (const cb of [...waiters]) {
    waiters.delete(cb);
    cb();
  }
}

function track<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return async (...args: A) => {
    pending++;
    try {
      return await fn(...args);
    } finally {
      pending--;
      settle();
    }
  };
}

/** Действий в полёте нет. */
export const actionsIdle = () => pending === 0;

/**
 * `cb` — когда действий в полёте не останется (сразу, если их нет). Страховка:
 * не дольше `maxWaitMs` (действие, оборванное чем-то ещё, счётчик не вернёт).
 * Возвращает отмену.
 */
export function whenActionsIdle(cb: () => void, maxWaitMs = 10_000): () => void {
  if (pending === 0) {
    cb();
    return () => {};
  }
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    window.clearTimeout(timer);
    waiters.delete(run);
    cb();
  };
  const timer = window.setTimeout(run, maxWaitMs);
  waiters.add(run);
  return () => {
    done = true;
    window.clearTimeout(timer);
    waiters.delete(run);
  };
}

export const loadHallDay = track(server.loadHallDay);
export const loadHallMonth = track(server.loadHallMonth);
export const searchGuests = track(server.searchGuests);
export const reservationCommand = track(server.reservationCommand);
