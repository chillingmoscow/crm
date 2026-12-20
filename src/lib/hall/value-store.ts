/**
 * Маленькое хранилище одного значения с подпиской — для `useSyncExternalStore`.
 *
 * Зачем: «Данные на 14:05» в плашках «Резервов» меняется на каждом удачном
 * чтении дня (опрос, событие канала), даже когда сам день тот же. Держать это
 * время в состоянии `useHallDay` значит перерисовывать весь зал на каждый
 * опрос; в хранилище его читают только плашки (`useStoreValue`).
 * Запись того же значения подписчиков не будит.
 */
export type ValueStore<T> = {
  get: () => T;
  set: (value: T) => void;
  subscribe: (listener: () => void) => () => void;
};

export function createValueStore<T>(initial: T): ValueStore<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next) => {
      if (Object.is(next, value)) return;
      value = next;
      for (const l of [...listeners]) l();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
