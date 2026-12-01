/**
 * Станция без интернета (дизайн «Удобство станции», §6): какие дни «Резервов»
 * держать в браузере, какие снимки выбросить, какой показать и что написать в
 * плашке. Чистый модуль без React и браузерных API — его проверяют node-тесты.
 */

/** Дни «Резервов», которые станция держит у себя: вчера, сегодня, завтра, послезавтра. */
export const SNAPSHOT_DAY_OFFSETS = [-1, 0, 1, 2] as const;

/** Снимок старше трёх суток не показываем и выбрасываем. */
export const SNAPSHOT_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

/** Окно дней свежим чтением обновляем не чаще раза в 5 минут (сам открытый день — после каждого чтения). */
export const SNAPSHOT_WINDOW_REFRESH_MS = 5 * 60 * 1000;

function addDays(date: string, count: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + count);
  return d.toISOString().slice(0, 10);
}

/** Рабочие даты, которые станция держит без интернета, от «сегодня» заведения. */
export function snapshotWindow(today: string): string[] {
  return SNAPSHOT_DAY_OFFSETS.map((offset) => addDays(today, offset));
}

/** Дата входит в окно снимков. */
export function inSnapshotWindow(date: string, today: string): boolean {
  return snapshotWindow(today).includes(date);
}

export type SnapshotMeta = {
  /** Ключ записи в хранилище. */
  key: string;
  /** Рабочая дата дня. */
  date: string;
  /** Когда снимок получен (часы браузера, мс). */
  savedAt: number;
};

/**
 * Какие снимки выбросить: старше трёх суток или день раньше вчерашнего.
 * Будущие дни за окном («через неделю») тоже не нужны — их станция не листает без связи.
 */
export function snapshotsToDrop(entries: readonly SnapshotMeta[], today: string, nowMs: number): string[] {
  const window = new Set(snapshotWindow(today));
  return entries
    .filter((e) => nowMs - e.savedAt > SNAPSHOT_MAX_AGE_MS || !window.has(e.date))
    .map((e) => e.key);
}

/**
 * Показать ли снимок вместо того, что уже на экране. `shownAt` — когда получены
 * данные на экране (null — на экране другой день). Снимок берём, если он свежее
 * показанного и не старше трёх суток.
 */
export function preferSnapshot(snapshotSavedAt: number | null, shownAt: number | null, nowMs: number): boolean {
  if (snapshotSavedAt === null) return false;
  if (nowMs - snapshotSavedAt > SNAPSHOT_MAX_AGE_MS) return false;
  return shownAt === null || snapshotSavedAt > shownAt;
}

function parts(ms: number, timeZone: string | undefined): { date: string; time: string } {
  const f = new Intl.DateTimeFormat("ru-RU", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.day}.${p.month}`, time: `${p.hour}:${p.minute}` };
}

/**
 * Плашка без связи: «Нет интернета — данные на 14:05». Если данные не сегодняшние
 * (по часам заведения) — с датой: «Нет интернета — данные на 30.11 23:40».
 * `dataAt = null` — время данных неизвестно.
 */
export function offlineBannerText(dataAt: number | null, nowMs: number, timeZone?: string): string {
  if (dataAt === null) return "Нет интернета — данные могли устареть";
  const data = parts(dataAt, timeZone);
  const now = parts(nowMs, timeZone);
  return `Нет интернета — данные на ${data.date === now.date ? data.time : `${data.date} ${data.time}`}`;
}

/** Подсказка на выключенных без связи кнопках. */
export const OFFLINE_ACTION_TIP = "Нет интернета";
