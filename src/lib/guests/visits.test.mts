import { test } from "node:test";
import assert from "node:assert/strict";
import {
  filterVisits,
  groupVisitsByMonth,
  latestVisitDate,
  parseGuestVisits,
  summarizeVisits,
} from "./visits.ts";

const raw = (over: Record<string, unknown>) => ({
  id: "r",
  venueId: "v1",
  venueName: "Woord",
  businessDate: "2026-11-26",
  startsAt: "2026-11-26T17:00:00Z",
  time: "20:00",
  durationMin: 180,
  partySize: 4,
  state: "finished",
  confirmed: true,
  lateMin: 0,
  channel: "call",
  wishes: null,
  wants: {},
  hookah: null,
  deposit: null,
  tables: ["Стол 7"],
  ...over,
});

const sample = parseGuestVisits({
  canView: true,
  today: "2026-11-30",
  visits: [
    raw({ id: "a", state: "booked", businessDate: "2026-12-05", startsAt: "2026-12-05T17:00:00Z" }),
    raw({ id: "z", state: "booked", businessDate: "2026-12-02", startsAt: "2026-12-02T17:00:00Z" }),
    raw({ id: "b", hookah: { prepare: true, mix: "Ягодный" }, wishes: " У окна " }),
    raw({ id: "c", businessDate: "2026-11-15", startsAt: "2026-11-15T17:00:00Z", partySize: 8, lateMin: 25, tables: ["VIP 2"], wants: { console: "ps5" } }),
    raw({ id: "d", state: "no_show", businessDate: "2026-11-02", startsAt: "2026-11-02T17:00:00Z" }),
    raw({ id: "e", businessDate: "2026-10-19", startsAt: "2026-10-19T17:00:00Z", partySize: 3, hookah: { prepare: false, mix: "ягодный" }, deposit: "5000", venueId: "v2" }),
    raw({ id: "f", state: "booked", businessDate: "2026-10-01", startsAt: "2026-10-01T17:00:00Z" }),
  ],
});

test("parse: неизвестный ответ — пусто, без права", () => {
  assert.deepEqual(parseGuestVisits(null), { canView: false, today: null, visits: [] });
});

test("parse: депозит числом, пустые пожелания — null", () => {
  const e = sample.visits.find((v) => v.id === "e")!;
  assert.equal(e.deposit, 5000);
  assert.equal(sample.visits.find((v) => v.id === "a")!.wishes, null);
  assert.equal(sample.visits.find((v) => v.id === "b")!.wishes, "У окна");
});

test("summary: пришёл, неявки, опоздания, средний стол", () => {
  const s = summarizeVisits(sample.visits, sample.today);
  assert.equal(s.came, 3);
  assert.equal(s.noShows, 1);
  assert.equal(s.late, 1);
  assert.equal(s.avgParty, 5);
  assert.equal(s.lastVisit?.id, "b");
  assert.equal(s.firstVisit?.id, "e");
  assert.equal(s.multiVenue, true);
});

test("summary: ближайший резерв — самый ранний будущий, прошедший «ждём» не считается", () => {
  const s = summarizeVisits(sample.visits, sample.today);
  assert.equal(s.next?.id, "z");
  assert.equal(s.upcoming, 2);
});

test("summary: любимые столы, кальян без повторов, пожелания к столу", () => {
  const s = summarizeVisits(sample.visits, sample.today);
  assert.deepEqual(s.favoriteTables, [
    { name: "Стол 7", count: 2 },
    { name: "VIP 2", count: 1 },
  ]);
  assert.deepEqual(s.hookahMixes, ["Ягодный"]);
  assert.equal(s.wantsConsole, "ps5");
  assert.deepEqual(s.wishes, ["У окна"]);
});

test("summary: без визитов", () => {
  const s = summarizeVisits([], null);
  assert.equal(s.avgParty, null);
  assert.equal(s.lastVisit, null);
  assert.equal(s.next, null);
});

test("filter: будущие без прошедших «ждём»", () => {
  assert.deepEqual(filterVisits(sample.visits, "upcoming", sample.today).map((v) => v.id), ["a", "z"]);
  assert.deepEqual(filterVisits(sample.visits, "came", sample.today).map((v) => v.id), ["b", "c", "e"]);
});

test("months: группы по рабочей дате, свежие первыми", () => {
  const g = groupVisitsByMonth(sample.visits);
  assert.deepEqual(g.map((x) => x.title), ["Декабрь 2026", "Ноябрь 2026", "Октябрь 2026"]);
  assert.equal(g[1].visits.length, 3);
});

test("latestVisitDate: самая поздняя из прошлого визита (чек, Notion) и резервов", () => {
  const at = (businessDate: string) => ({ lastVisit: { businessDate } as never });
  assert.equal(latestVisitDate(null, null), null);
  assert.equal(latestVisitDate("2026-10-01", null), "2026-10-01");
  assert.equal(latestVisitDate(undefined, at("2026-11-20")), "2026-11-20");
  // Сегодняшняя посадка позже прошлого визита — показываем её, как список гостей.
  assert.equal(latestVisitDate("2026-11-20", at("2026-12-01")), "2026-12-01");
  // Чек Quick Resto позже последнего резерва.
  assert.equal(latestVisitDate("2026-11-25", at("2026-11-01")), "2026-11-25");
  assert.equal(latestVisitDate("2026-11-25", { lastVisit: null }), "2026-11-25");
});
