/**
 * Серверные действия «Зала» и запись параметров в адрес.
 *
 * В Next 15 `history.replaceState` становится ACTION_RESTORE, а он делит
 * очередь роутера с серверными действиями и переходами и помечает незавершённое
 * отброшенным (`discarded`): обещание серверного действия Next всё равно завершит
 * сам (ответ или ошибка придут), но обновлённая им разметка в роутер не попадёт до
 * следующего обновления, а отброшенный переход (`router.push`) не случится вовсе —
 * клик «ничего не делает». Поэтому адрес пишем, только когда действий в полёте нет,
 * а ожидающую запись сбрасываем на любом переходе. Без React и `window` —
 * проверяется тестами (`action-gate.test.mts`).
 *
 * Принятый риск: серверные действия общих элементов оболочки (колокольчик —
 * `getNotifications`, палитра) идут мимо этой очереди. Совпав с записью адреса,
 * такое действие теряет только применение своей разметки к роутеру (данные оно
 * возвращает обещанием, и колокольчик берёт их оттуда); общий шлюз на всё
 * приложение ради этого не делаем. Переходы оболочки — только через `useAppRouter`
 * (`src/hooks/use-app-router.ts`): он сбрасывает ожидающую запись до перехода.
 */

export type Timers = {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
};

export const realTimers: Timers = {
  set: (fn, ms) => globalThis.setTimeout(fn, ms),
  clear: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** Дольше этого действие не считается «в полёте»: оборванное не держит очередь вечно. */
export const ACTION_CEILING_MS = 15_000;
/**
 * Дольше этого запись адреса не ждёт. Не меньше потолка действия: иначе запись
 * ушла бы посреди долгого действия (слабый Wi-Fi) — ровно то, от чего очередь.
 */
export const IDLE_MAX_WAIT_MS = ACTION_CEILING_MS;

export type ActionGate = {
  /** Действие началось; вернуть — когда закончилось (повтор безопасен). */
  begin: () => () => void;
  idle: () => boolean;
  /** `cb`, когда действий не останется (сразу, если их нет); не дольше `maxWaitMs`. Возвращает отмену. */
  whenIdle: (cb: () => void, maxWaitMs?: number) => () => void;
};

export function createActionGate(timers: Timers = realTimers, ceilingMs = ACTION_CEILING_MS): ActionGate {
  let pending = 0;
  const waiters = new Set<() => void>();
  const settle = () => {
    if (pending > 0) return;
    for (const w of [...waiters]) w();
  };
  return {
    begin() {
      pending++;
      let done = false;
      const end = () => {
        if (done) return;
        done = true;
        timers.clear(handle);
        pending--;
        settle();
      };
      const handle = timers.set(end, ceilingMs);
      return end;
    },
    idle: () => pending === 0,
    whenIdle(cb, maxWaitMs = IDLE_MAX_WAIT_MS) {
      if (pending === 0) {
        cb();
        return () => {};
      }
      let done = false;
      const run = () => {
        if (done) return;
        done = true;
        timers.clear(handle);
        waiters.delete(run);
        cb();
      };
      const handle = timers.set(run, maxWaitMs);
      waiters.add(run);
      return () => {
        done = true;
        timers.clear(handle);
        waiters.delete(run);
      };
    },
  };
}

export type ParamsPatch = Record<string, string | null>;

export type UrlQueue = {
  /** Добавить изменения адреса; запишутся, когда действий в полёте не будет. */
  schedule: (patch: ParamsPatch) => void;
  /** Есть отложенная запись. */
  pending: () => boolean;
  /** Сбросить отложенное (уход со страницы, «Назад», переход по ссылке). */
  cancel: () => void;
};

/**
 * Очередь записи адреса одного экрана. Путь запоминается при постановке:
 * если к моменту записи страница уже другая — запись отбрасывается.
 */
export function createUrlQueue(
  gate: ActionGate,
  currentPath: () => string,
  write: (patch: ParamsPatch) => void,
): UrlQueue {
  let queued: ParamsPatch | null = null;
  let path = "";
  let stop: (() => void) | null = null;
  const reset = () => {
    queued = null;
    stop?.();
    stop = null;
  };
  const flush = () => {
    const patch = queued;
    queued = null;
    stop = null;
    if (!patch || currentPath() !== path) return;
    write(patch);
  };
  return {
    schedule(patch) {
      if (queued) {
        Object.assign(queued, patch);
        return;
      }
      queued = { ...patch };
      path = currentPath();
      const cancel = gate.whenIdle(flush);
      // Без действий `whenIdle` уже вызвал `flush`: отмена не нужна.
      stop = queued ? cancel : null;
    },
    pending: () => queued !== null,
    cancel: reset,
  };
}

/**
 * Адрес Next сменился. Пока наша запись ждёт, эхо прежней нашей же записи
 * (`lastWritten`) пропускаем — хостес уже выбрала дальше, и экран не должен
 * откатиться; любой другой адрес — переход снаружи: он главнее ожидающей записи
 * (её сбросить, адрес принять). Без ожидающей записи адрес просто принимается.
 */
export function onUrlChange(pending: boolean, search: string, lastWritten: string | null): "ignore" | "adopt" | "cancel-and-adopt" {
  if (!pending) return "adopt";
  return search === lastWritten ? "ignore" : "cancel-and-adopt";
}
