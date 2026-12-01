/**
 * «Пульс» заведения (миграция 477): база шлёт в приватный канал заведения
 * `station:pulse:<venue>` событие `pulse` с разделом `{ s: "<раздел>" }` — одно на
 * транзакцию. Станция подписана на канал своего заведения; блок главной перечитывает
 * себя, когда пришёл пульс раздела, от которого он зависит. Данных пульс не несёт.
 * Чистый модуль без React и Next.
 */

import type { HomeBlock } from "./home-blocks.ts";

/** `orders` — открытые заказы кассы на столах «Резервов» (485), отдельно от `reservations`. */
export const PULSE_SECTIONS = ["reservations", "tasks", "marks", "attendance", "shifts", "payouts", "sales", "orders"] as const;
export type PulseSection = (typeof PULSE_SECTIONS)[number];

export const PULSE_EVENT = "pulse";
export function pulseTopic(venueId: string): string {
  return `station:pulse:${venueId}`;
}

/** От каких разделов зависит блок главной станции. */
export const BLOCK_SECTIONS: Record<HomeBlock, readonly PulseSection[]> = {
  // Оборот, чаевые, депозиты — из продаж дня (sales_days).
  metrics: ["sales"],
  // «Смена сейчас» и плитка «На смене»: отметки станции, табель и опубликованный график.
  shift: ["marks", "attendance", "shifts"],
  reservations: ["reservations"],
  tasks: ["tasks"],
  payouts: ["payouts"],
};

/** Блоки, которые надо перечитать после пульса этих разделов. */
export function blocksForSections(sections: Iterable<PulseSection>): HomeBlock[] {
  const changed = new Set(sections);
  return (Object.keys(BLOCK_SECTIONS) as HomeBlock[]).filter((block) =>
    BLOCK_SECTIONS[block].some((s) => changed.has(s)),
  );
}

/**
 * Раздел из сообщения broadcast (`payload` события; realtime-js может отдать и
 * обёртку `{ payload: {...} }`). Не пульс — null.
 */
export function pulseSection(message: unknown): PulseSection | null {
  if (!message || typeof message !== "object") return null;
  const m = message as Record<string, unknown>;
  const s = typeof m.s === "string" ? m.s : pulseSection(m.payload);
  return (PULSE_SECTIONS as readonly unknown[]).includes(s) ? (s as PulseSection) : null;
}

/**
 * Касается ли пульс блока. null — «перечитать всё» (подписка только что
 * (пере)подключилась: правки, сделанные без неё, могли пройти мимо).
 */
export function pulseConcerns(section: PulseSection | null, sections: readonly PulseSection[]): boolean {
  return section === null ? sections.length > 0 : sections.includes(section);
}

/** Запасной опрос блока — раз в минуту и при живой подписке. */
export const POLL_MS = 60_000;

/** Пауза перед перечитыванием по событию: несколько событий подряд — одно чтение. */
export const PULSE_DEBOUNCE_MS = 300;

type Timers = {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};
const realTimers: Timers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
};

/**
 * Один «шлюз» чтения блока для всех поводов — пульса, события станции, опроса и
 * «Повторить»: параллельно два чтения не идут.
 * - `trigger()` — по событию: запуск через `delayMs`, новое событие откладывает снова;
 * - `now()` — сразу (опрос, повтор); идёт чтение — ждёт одно повторное после него.
 * Всё, что пришло во время чтения, сливается в одно повторное чтение.
 */
export function createCoalescer(run: () => Promise<unknown>, delayMs: number, timers: Timers = realTimers) {
  let timer: unknown = null;
  let running = false;
  let queued: { promise: Promise<void>; resolve: () => void; reject: (e: unknown) => void } | null = null;
  let disposed = false;

  const launch = (): Promise<void> => {
    running = true;
    const p = (async () => {
      await run();
    })();
    p.catch(() => {}).finally(() => {
      running = false;
      const q = queued;
      queued = null;
      if (q) {
        if (disposed) q.resolve();
        else launch().then(q.resolve, q.reject);
      }
    });
    return p;
  };

  const request = (): Promise<void> => {
    if (disposed) return Promise.resolve();
    if (timer !== null) {
      timers.clearTimeout(timer);
      timer = null;
    }
    if (!running) return launch();
    if (!queued) {
      let resolve!: () => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      queued = { promise, resolve, reject };
    }
    return queued.promise;
  };

  return {
    trigger() {
      if (disposed) return;
      if (timer !== null) timers.clearTimeout(timer);
      timer = timers.setTimeout(() => {
        timer = null;
        void request().catch(() => {});
      }, delayMs);
    },
    now: request,
    dispose() {
      disposed = true;
      if (timer !== null) timers.clearTimeout(timer);
      timer = null;
    },
  };
}
