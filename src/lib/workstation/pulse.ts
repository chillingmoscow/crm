/**
 * «Пульс» заведения (миграция 476): номера версий разделов в `public.venue_pulse`.
 * Станция подписана на строку своего заведения; блок главной перечитывает себя,
 * когда меняется версия раздела, от которого он зависит. Данных пульс не несёт.
 * Чистый модуль без React и Next.
 */

import type { HomeBlock } from "./home-blocks.ts";

export const PULSE_SECTIONS = ["reservations", "tasks", "attendance", "payouts", "sales"] as const;
export type PulseSection = (typeof PULSE_SECTIONS)[number];
export type PulseVersions = Record<PulseSection, number>;

/** От каких разделов зависит блок главной станции. */
export const BLOCK_SECTIONS: Record<HomeBlock, readonly PulseSection[]> = {
  // Оборот, чаевые, депозиты — из продаж дня (sales_days).
  metrics: ["sales"],
  // «Смена сейчас»: отметки станции и табель.
  shift: ["attendance"],
  reservations: ["reservations"],
  tasks: ["tasks"],
  payouts: ["payouts"],
};

/** Блоки, которые надо перечитать, когда поменялись эти разделы. */
export function blocksForSections(sections: Iterable<PulseSection>): HomeBlock[] {
  const changed = new Set(sections);
  return (Object.keys(BLOCK_SECTIONS) as HomeBlock[]).filter((block) =>
    BLOCK_SECTIONS[block].some((s) => changed.has(s)),
  );
}

/** Строка пульса из базы или события realtime → версии; не строка пульса — null. */
export function parsePulse(row: unknown): PulseVersions | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const out = {} as PulseVersions;
  for (const s of PULSE_SECTIONS) {
    const n = typeof r[s] === "string" ? Number(r[s]) : r[s];
    if (typeof n !== "number" || !Number.isFinite(n)) return null;
    out[s] = n;
  }
  return out;
}

/** Ни одной правки ещё не было — строки пульса нет, все версии нулевые. */
export const ZERO_PULSE: PulseVersions = { reservations: 0, tasks: 0, attendance: 0, payouts: 0, sales: 0 };

/**
 * Свести известные версии с пришедшими: версии только растут, поэтому берём большую
 * по каждому разделу — запоздавшее чтение строки не откатит более свежее событие.
 * Ничего не выросло — прежний объект (без лишней перерисовки).
 */
export function mergePulse(prev: PulseVersions | null, next: PulseVersions): PulseVersions {
  if (!prev) return next;
  let grown = false;
  const out = { ...prev };
  for (const s of PULSE_SECTIONS) {
    if (next[s] > prev[s]) {
      out[s] = next[s];
      grown = true;
    }
  }
  return grown ? out : prev;
}

/**
 * Ключ версий нужных разделов: блок перечитывается, когда ключ меняется.
 * null — пульса пока нет (подписка не прочитала строку).
 */
export function pulseKey(versions: PulseVersions | null, sections: readonly PulseSection[]): string | null {
  if (!versions || sections.length === 0) return null;
  return sections.map((s) => versions[s]).join(":");
}

/** Опрос блока: при живой подписке — запасной и редкий. */
export const POLL_MS = 60_000;
export const LIVE_POLL_MS = 180_000;
export function pollInterval(live: boolean): number {
  return live ? LIVE_POLL_MS : POLL_MS;
}

/** Пауза перед перечитыванием: несколько событий подряд — одно чтение. */
export const PULSE_DEBOUNCE_MS = 300;

type Timers = {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

/**
 * Перечитывание по событиям: `trigger()` откладывает запуск на `delayMs` (новое
 * событие откладывает снова); пока чтение идёт, новые события копятся в одно
 * повторное чтение после него — параллельно два чтения не идут.
 */
export function createCoalescer(
  run: () => Promise<unknown>,
  delayMs: number,
  timers: Timers = { setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms), clearTimeout: (h) => globalThis.clearTimeout(h as never) },
) {
  let timer: unknown = null;
  let running = false;
  let pending = false;
  let disposed = false;

  const start = () => {
    timer = null;
    if (disposed) return;
    if (running) {
      pending = true;
      return;
    }
    running = true;
    void Promise.resolve()
      .then(run)
      .catch(() => {})
      .finally(() => {
        running = false;
        if (pending && !disposed) {
          pending = false;
          start();
        }
      });
  };

  return {
    trigger() {
      if (disposed) return;
      if (timer !== null) timers.clearTimeout(timer);
      timer = timers.setTimeout(start, delayMs);
    },
    dispose() {
      disposed = true;
      if (timer !== null) timers.clearTimeout(timer);
      timer = null;
    },
  };
}
