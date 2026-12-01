"use client";

import type { HallDay } from "@/lib/hall/map";

import { snapshotsToDrop } from "./offline";

/**
 * Снимки данных станции в IndexedDB браузера станции — чтобы без интернета
 * «Резервы» и главная открывались с последней загруженной картиной.
 *
 * - `hall` — дни «Резервов» (`crm_hall_day`): ключ `<заведение>:<дата>`;
 * - `blocks` — последние данные блоков главной: ключ `<заведение>:<блок>`;
 * - `meta` — кто вошёл (`owner`): вошёл другой человек — снимки прежнего стираются.
 *
 * Только на станции (вызывающий проверяет режим станции). Любая ошибка
 * хранилища (приватный режим, переполнение, нет IndexedDB) — тихо `null`:
 * без снимков станция просто работает как раньше.
 */

const DB_NAME = "station-offline";
const DB_VERSION = 1;
type StoreName = "hall" | "blocks" | "meta";

export type HallSnapshot = { key: string; venueId: string; date: string; day: HallDay; savedAt: number };
export type BlockSnapshot<T = unknown> = { key: string; venueId: string; block: string; data: T; savedAt: number };

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of ["hall", "blocks", "meta"] as const) {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function run<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | void): Promise<T | null> {
  return openDb().then(
    (db) =>
      new Promise<T | null>((resolve) => {
        if (!db) return resolve(null);
        try {
          const tx = db.transaction(store, mode);
          const req = fn(tx.objectStore(store));
          tx.oncomplete = () => resolve(req ? ((req.result as T) ?? null) : null);
          tx.onerror = () => resolve(null);
          tx.onabort = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
  );
}

const hallKey = (venueId: string, date: string) => `${venueId}:${date}`;
const blockKey = (venueId: string, block: string) => `${venueId}:${block}`;

export function saveHallSnapshot(venueId: string, day: HallDay, savedAt: number): Promise<unknown> {
  const row: HallSnapshot = { key: hallKey(venueId, day.businessDate), venueId, date: day.businessDate, day, savedAt };
  return run("hall", "readwrite", (s) => {
    s.put(row);
  });
}

export async function readHallSnapshot(venueId: string, date: string): Promise<HallSnapshot | null> {
  return run<HallSnapshot>("hall", "readonly", (s) => s.get(hallKey(venueId, date)));
}

/** Выбросить снимки дней вне окна и старше трёх суток (`snapshotsToDrop`). */
export async function pruneHallSnapshots(venueId: string, today: string, nowMs: number): Promise<void> {
  const all = (await run<HallSnapshot[]>("hall", "readonly", (s) => s.getAll())) ?? [];
  const drop = snapshotsToDrop(
    all.filter((r) => r.venueId === venueId),
    today,
    nowMs,
  );
  // Снимки другого заведения (станцию перевели) тоже не нужны.
  for (const r of all) if (r.venueId !== venueId) drop.push(r.key);
  if (drop.length === 0) return;
  await run("hall", "readwrite", (s) => {
    for (const key of drop) s.delete(key);
  });
}

export function saveBlockSnapshot<T>(venueId: string, block: string, data: T, savedAt: number): Promise<unknown> {
  const row: BlockSnapshot<T> = { key: blockKey(venueId, block), venueId, block, data, savedAt };
  return run("blocks", "readwrite", (s) => {
    s.put(row);
  });
}

export function readBlockSnapshot<T>(venueId: string, block: string): Promise<BlockSnapshot<T> | null> {
  return run<BlockSnapshot<T>>("blocks", "readonly", (s) => s.get(blockKey(venueId, block)));
}

async function clearData(): Promise<void> {
  await run("hall", "readwrite", (s) => {
    s.clear();
  });
  await run("blocks", "readwrite", (s) => {
    s.clear();
  });
}

/**
 * Снимки принадлежат вошедшему: вошёл другой человек — снимки прежнего стираем
 * (права на подробности гостей и выплаты у людей разные).
 */
export async function claimOfflineData(userId: string): Promise<void> {
  const owner = await run<{ key: string; value: string }>("meta", "readonly", (s) => s.get("owner"));
  if (owner?.value === userId) return;
  await clearData();
  await run("meta", "readwrite", (s) => {
    s.put({ key: "owner", value: userId });
  });
}

/** Вход станции закрыт (экран ПИНа): снимки стереть. */
export async function clearOfflineData(): Promise<void> {
  await clearData();
  await run("meta", "readwrite", (s) => {
    s.delete("owner");
  });
}
