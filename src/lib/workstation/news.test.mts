import { test } from "node:test";
import assert from "node:assert/strict";

import type { StationRelease } from "../../content/station-news/types.ts";
import { loginDeck, menuDeck, parseSeen, type SeenRow } from "./news.ts";

const TODAY = "2026-12-31";
const rel = (id: string, extra: Partial<StationRelease> = {}): StationRelease => ({
  id,
  date: id.slice(0, 10),
  slides: [{ title: id, text: "текст", media: { type: "image", src: "a.webp", alt: "a" } }],
  ...extra,
});
const seen = (releaseId: string, shows = 0, done = false): SeenRow => ({ releaseId, shows, done });

test("30 дней включительно, будущая дата тоже показывается", () => {
  const deck = loginDeck([rel("2026-11-30-old"), rel("2026-12-01-edge"), rel("2027-01-02-soon")], [], TODAY);
  assert.deepEqual(deck.ids, ["2026-12-01-edge", "2027-01-02-soon"]);
});

test("досмотренные и показанные дважды не всплывают, один показ — всплывает", () => {
  const all = [rel("2026-12-10-a"), rel("2026-12-11-b"), rel("2026-12-12-c")];
  const deck = loginDeck(all, [seen(all[0].id, 1, true), seen(all[1].id, 2), seen(all[2].id, 1), seen("2020-01-01-gone", 5)], TODAY);
  assert.deepEqual(deck.ids, ["2026-12-12-c"]);
});

test("слайды по порядку выхода, мелочи всех обновлений — одним слайдом в конце", () => {
  const deck = loginDeck(
    [rel("2026-12-12-b", { minor: ["вторая"] }), rel("2026-12-12-a"), rel("2026-12-10-z", { slides: undefined, minor: ["первая"] })],
    [],
    TODAY,
  );
  assert.deepEqual(deck.ids, ["2026-12-10-z", "2026-12-12-a", "2026-12-12-b"]);
  assert.deepEqual(
    deck.pages.map((p) => (p.kind === "slide" ? p.title : p.items)),
    ["2026-12-12-a", "2026-12-12-b", ["первая", "вторая"]],
  );
});

test("только мелочи — один слайд; нечего показывать — пусто", () => {
  assert.equal(loginDeck([rel("2026-12-10-z", { slides: undefined, minor: ["x"] })], [], TODAY).pages.length, 1);
  assert.deepEqual(loginDeck([], [], TODAY), { ids: [], pages: [] });
});

test("из меню видны и досмотренные; без свежих — самое последнее", () => {
  const all = [rel("2026-12-10-a"), rel("2026-12-11-b")];
  assert.deepEqual(menuDeck(all, TODAY).ids, ["2026-12-10-a", "2026-12-11-b"]);
  assert.deepEqual(menuDeck([rel("2026-01-02-b"), rel("2026-01-01-a")], TODAY).ids, ["2026-01-02-b"]);
  assert.deepEqual(menuDeck([], TODAY), { ids: [], pages: [] });
});

test("отметки из базы: мусор — null", () => {
  assert.deepEqual(parseSeen([{ releaseId: "a", shows: 1, done: false }]), [seen("a", 1)]);
  assert.equal(parseSeen(null), null);
  assert.equal(parseSeen([{ releaseId: 1 }]), null);
});
