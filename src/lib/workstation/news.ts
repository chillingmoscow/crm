/**
 * «Что нового» на станции: что показать из `src/content/station-news`. Чистый
 * модуль. После входа — обновления за 30 дней, не досмотренные и показанные
 * меньше двух раз; из меню — все за 30 дней, а без свежих — последнее.
 */
import type { StationMedia, StationRelease } from "../../content/station-news/types.ts";

export const NEWS_DAYS = 30;
export const NEWS_MAX_SHOWS = 2;

export type SeenRow = { releaseId: string; shows: number; done: boolean };

export type NewsPage =
  | { kind: "slide"; releaseId: string; title: string; text: string; media?: StationMedia }
  | { kind: "minor"; items: string[] };

export type NewsDeck = { ids: string[]; pages: NewsPage[] };

const byOrder = (a: StationRelease, b: StationRelease) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id);

function recent(releases: readonly StationRelease[], today: string): StationRelease[] {
  const from = new Date(`${today}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - NEWS_DAYS);
  const min = from.toISOString().slice(0, 10);
  return releases.filter((r) => r.date >= min).sort(byOrder);
}

function toDeck(releases: StationRelease[]): NewsDeck {
  const pages: NewsPage[] = releases.flatMap((r) =>
    (r.slides ?? []).map((s) => ({ kind: "slide" as const, releaseId: r.id, ...s })),
  );
  const items = releases.flatMap((r) => r.minor ?? []);
  if (items.length) pages.push({ kind: "minor", items });
  return { ids: releases.map((r) => r.id), pages };
}

export function loginDeck(releases: readonly StationRelease[], seen: readonly SeenRow[], today: string): NewsDeck {
  const hidden = new Set(seen.filter((s) => s.done || s.shows >= NEWS_MAX_SHOWS).map((s) => s.releaseId));
  return toDeck(recent(releases, today).filter((r) => !hidden.has(r.id)));
}

export function menuDeck(releases: readonly StationRelease[], today: string): NewsDeck {
  const fresh = recent(releases, today);
  return toDeck(fresh.length ? fresh : [...releases].sort(byOrder).slice(-1));
}

/** Ответ `station_news_state`; `null` — не тот вид, показывать нечего. */
export function parseSeen(data: unknown): SeenRow[] | null {
  if (!Array.isArray(data)) return null;
  const ok = data.every(
    (r) => r && typeof r.releaseId === "string" && typeof r.shows === "number" && typeof r.done === "boolean",
  );
  return ok ? (data as SeenRow[]) : null;
}
