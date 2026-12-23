/** Браузерная часть кнопки «Подключить Telegram» без React — под `node --test`. */

const LOAD_FAILED = "Не удалось загрузить вход Telegram. Проверьте интернет и нажмите ещё раз";

/**
 * Загрузка библиотеки входа, одна на страницу. `inject` вставляет скрипт и
 * возвращает его удаление. Ошибка, тайм-аут или файл без `Telegram.Login` —
 * сбой, и следующий вызов загружает заново.
 */
export function createLibraryLoader({ isReady, inject, timeoutMs }: {
  isReady: () => boolean;
  inject: (onload: () => void, onerror: () => void) => () => void;
  timeoutMs: number;
}): () => Promise<void> {
  let loading: Promise<void> | null = null;
  return () => {
    if (isReady()) return Promise.resolve();
    loading ??= new Promise<void>((resolve, reject) => {
      const settle = () => {
        clearTimeout(timer);
        loading = null;
        if (isReady()) return resolve();
        remove();
        reject(new Error(LOAD_FAILED));
      };
      const timer = setTimeout(settle, timeoutMs);
      const remove = inject(settle, settle);
    });
    return loading;
  };
}

/**
 * Попытки входа. Окно Telegram у страницы одно, и прежняя попытка узнаёт о его
 * закрытии уже после успеха новой, поэтому слушаем только последнюю и один раз.
 */
export function createAttempts() {
  let current = 0;
  return {
    start<T>(callback: (result: T) => void): (result: T) => void {
      const mine = ++current;
      return (result) => {
        if (mine !== current) return;
        current += 1;
        callback(result);
      };
    },
    cancel() {
      current += 1;
    },
  };
}
