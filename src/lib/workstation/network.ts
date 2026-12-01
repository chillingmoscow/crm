"use client";

import { useSyncExternalStore } from "react";

/**
 * Есть ли у станции связь с сервером. Одно состояние на вкладку:
 *
 * - `navigator.onLine = false` или событие `offline` — связи нет сразу;
 * - неудачный запрос (чтение «Резервов», блока главной, сигнал присутствия)
 *   сообщает `reportNetworkFailure()` — тогда проверяем сервер лёгким запросом
 *   к статике (`HEAD /sw.js`, без входа и базы, 5 с на ответ). Любой ответ
 *   сервера — связь есть (ошибка базы — не «нет интернета»), нет ответа — нет;
 * - без связи проверяем раз в 10 с и на событие `online`; ответ пришёл —
 *   связь вернулась, подписчики `onReconnect` перечитывают данные.
 *
 * Работает только пока запущено наблюдение (`startNetworkWatch` — режим
 * станции); у обычного входа `useNetworkOffline` всегда `false`.
 */

const PROBE_TIMEOUT_MS = 5_000;
const PROBE_EVERY_MS = 10_000;

let offline = false;
let watchers = 0;
let probing = false;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const reconnectListeners = new Set<() => void>();

function schedule(delay = PROBE_EVERY_MS): void {
  if (timer) clearTimeout(timer);
  timer = undefined;
  if (watchers > 0 && offline) timer = setTimeout(() => void probe(), delay);
}

function setOffline(next: boolean): void {
  if (next === offline) return;
  offline = next;
  for (const l of listeners) l();
  if (!next) for (const l of reconnectListeners) l();
}

async function probe(): Promise<void> {
  if (probing || watchers === 0) return;
  probing = true;
  try {
    if (navigator.onLine === false) {
      setOffline(true);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
    try {
      await fetch(`/sw.js?probe=${Date.now()}`, { method: "HEAD", cache: "no-store", signal: ctrl.signal });
      setOffline(false);
    } catch {
      setOffline(true);
    } finally {
      clearTimeout(t);
    }
  } finally {
    probing = false;
    schedule();
  }
}

const onOffline = () => {
  setOffline(true);
  schedule();
};
const onOnline = () => void probe();

/** Запустить наблюдение (режим станции). Возвращает остановку. */
export function startNetworkWatch(): () => void {
  watchers += 1;
  if (watchers === 1) {
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    if (navigator.onLine === false) onOffline();
  }
  return () => {
    watchers -= 1;
    if (watchers > 0) return;
    window.removeEventListener("offline", onOffline);
    window.removeEventListener("online", onOnline);
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
}

/** Запрос к серверу не прошёл: проверить, есть ли связь. */
export function reportNetworkFailure(): void {
  if (watchers > 0) void probe();
}

/** Страница открыта из сохранённой копии: считаем, что связи нет, и сразу проверяем. */
export function assumeOffline(): void {
  if (watchers === 0) return;
  setOffline(true);
  schedule(1_000);
}

export function isNetworkOffline(): boolean {
  return offline;
}

/** Связь вернулась (было «нет связи» → «есть»). Возвращает отписку. */
export function onReconnect(cb: () => void): () => void {
  reconnectListeners.add(cb);
  return () => reconnectListeners.delete(cb);
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Нет связи с сервером. `enabled = false` (не станция) — всегда `false`. */
export function useNetworkOffline(enabled: boolean): boolean {
  return useSyncExternalStore(
    subscribe,
    () => enabled && offline,
    () => false,
  );
}
