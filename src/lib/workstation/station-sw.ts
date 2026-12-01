"use client";

/**
 * Service worker на станции (`public/sw.js`): тот же файл и та же регистрация,
 * что у Web Push. Станция регистрирует его всегда — он хранит файлы сборки и
 * последние страницы «Главной» и «Резервов» для просмотра без интернета.
 * Без защищённого адреса (http не на localhost) service worker недоступен —
 * тогда без связи работает только уже открытая страница (снимки IndexedDB).
 */

const WAIT_ACTIVE_MS = 10_000;

function supported(): boolean {
  return typeof navigator !== "undefined" && "serviceWorker" in navigator;
}

async function activeWorker(): Promise<ServiceWorker | null> {
  if (!supported()) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    return reg?.active ?? null;
  } catch {
    return null;
  }
}

/**
 * Регистрация на станции. `userId` — кто вошёл: сохранённые страницы другого
 * человека service worker стирает. Заодно отдаёт ему файлы сборки, уже
 * загруженные этой страницей (первая страница грузится до регистрации).
 */
export async function registerStationWorker(userId: string): Promise<void> {
  if (!supported()) return;
  try {
    const reg = await navigator.serviceWorker.register("/sw.js");
    const start = Date.now();
    while (!reg.active && Date.now() - start < WAIT_ACTIVE_MS) {
      await new Promise((r) => setTimeout(r, 200));
    }
    const worker = reg.active;
    if (!worker) return;
    worker.postMessage({ type: "station-owner", userId });
    const urls = performance
      .getEntriesByType("resource")
      .map((e) => e.name)
      .filter((name) => {
        try {
          const u = new URL(name);
          return u.origin === location.origin && u.pathname.startsWith("/_next/static/");
        } catch {
          return false;
        }
      });
    if (urls.length) worker.postMessage({ type: "station-precache", urls });
  } catch {
    // без service worker станция работает как раньше
  }
}

/** Не станция: сохранённое для станции в этом браузере стереть (если service worker есть). */
export function forgetStationPages(): void {
  if (!supported() || !navigator.serviceWorker.controller) return;
  navigator.serviceWorker.controller.postMessage({ type: "station-owner", userId: null });
}

/** Вход станции закрыт: сохранённые страницы прошлого входа стереть. */
export async function clearStationPages(): Promise<void> {
  (await activeWorker())?.postMessage({ type: "station-clear" });
}

let source: Promise<number | null> | null = null;

/**
 * Эта страница открыта из сохранённой копии (связи не было)? Возвращает, когда
 * копия сохранена (часы браузера), или `null` — страница пришла с сервера.
 * Ответ один на загрузку страницы.
 */
export function pageCachedAt(): Promise<number | null> {
  if (source) return source;
  source = new Promise<number | null>((resolve) => {
    const controller = supported() ? navigator.serviceWorker.controller : null;
    if (!controller) return resolve(null);
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 1_000);
    channel.port1.onmessage = (e: MessageEvent<{ cachedAt?: unknown }>) => {
      clearTimeout(timer);
      const at = e.data?.cachedAt;
      resolve(typeof at === "number" && at > 0 ? at : null);
    };
    try {
      controller.postMessage({ type: "station-page-source" }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
  return source;
}
