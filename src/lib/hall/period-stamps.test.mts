import { test } from "node:test";
import assert from "node:assert/strict";
import type { HallDayReservation } from "./map.ts";
import type { HallPeriodData } from "./period-rows.ts";
import { forgetDate, mergePeriod, periodWithDay, readStamps, staleDates } from "./period-stamps.ts";
import type { HallTable } from "./types.ts";

const res = (id: string) => ({ id }) as HallDayReservation;
const table = (id: string, code = id) => ({ id, code }) as HallTable;
const data = (days: [string, string[]][], tables: HallTable[] = []): HallPeriodData => ({
  from: "2026-12-01",
  to: "2026-12-31",
  tables,
  days: days.map(([date, ids]) => ({ date, reservations: ids.map(res) })),
});
const shape = (d: HallPeriodData) => d.days.map((x) => [x.date, x.reservations.map((r) => r.id)]);

test("перечитываются только изменившиеся даты; дата на экране берётся из живого дня", () => {
  const read = { "2026-12-09": "a", "2026-12-10": "b", "2026-12-12": "c" };
  assert.deepEqual(staleDates(read, read, "2026-12-09"), []);
  assert.deepEqual(staleDates(read, { ...read, "2026-12-09": "a2" }, "2026-12-09"), [], "касса поменяла сегодняшние");
  assert.deepEqual(staleDates(read, { ...read, "2026-12-09": "a2" }, "2026-12-10"), ["2026-12-09"], "ушли с этого дня");
  // Появилась новая дата, а из другой удалили последний резерв.
  assert.deepEqual(
    staleDates(read, { "2026-12-09": "a", "2026-12-10": "b", "2026-12-20": "d" }, "2026-12-09"),
    ["2026-12-12", "2026-12-20"],
  );
});

test("отметки прочитанного: свежие внутри перечитанного, пропущенная дата на экране остаётся прежней", () => {
  const read = { "2026-12-09": "a", "2026-12-10": "b", "2026-12-12": "c" };
  const now = { "2026-12-09": "a2", "2026-12-10": "b2" };
  assert.deepEqual(readStamps(read, now, "2026-12-10", "2026-12-12"), { "2026-12-09": "a", "2026-12-10": "b2" });
});

test("перечитанный кусок заменяет свои даты и не трогает остальные", () => {
  const before = data([["2026-12-09", ["a"]], ["2026-12-10", ["b"]], ["2026-12-12", ["c"]]], [table("t1", "1"), table("t2", "2")]);
  const part: HallPeriodData = { ...data([["2026-12-11", ["n"]]], [table("t2", "2а")]), from: "2026-12-10", to: "2026-12-12" };
  const after = mergePeriod(before, part);
  assert.deepEqual(shape(after), [["2026-12-09", ["a"]], ["2026-12-11", ["n"]]]);
  assert.deepEqual([after.from, after.to], ["2026-12-01", "2026-12-31"], "период прежний");
  assert.deepEqual(after.tables.map((t) => t.code), ["1", "2а"]);
});

test("день с экрана остаётся в периоде, когда с него уходят", () => {
  const before = data([["2026-12-09", ["a"]], ["2026-12-10", ["b"]]]);
  const live = [res("a"), res("z")];
  const after = periodWithDay(before, "2026-12-09", live);
  assert.deepEqual(shape(after), [["2026-12-09", ["a", "z"]], ["2026-12-10", ["b"]]]);
  assert.equal(periodWithDay(after, "2026-12-09", live), after, "тот же день — те же данные, без перерисовки");
  assert.deepEqual(shape(periodWithDay(before, "2026-12-09", [])), [["2026-12-10", ["b"]]]);
  assert.equal(periodWithDay(before, "2026-12-15", []), before, "пустой день, которого и не было");
  assert.equal(periodWithDay(before, "2027-01-05", live), before, "вне периода");
});

test("день, с которого ушли, перечитывается, даже если в базе по нему ничего не менялось", () => {
  const read = { "2026-12-09": "a", "2026-12-10": "b" };
  assert.deepEqual(staleDates(forgetDate(read, "2026-12-09"), read, "2026-12-10"), ["2026-12-09"]);
  assert.deepEqual(staleDates(forgetDate(read, "2026-12-15"), read, "2026-12-10"), ["2026-12-15"], "дата без резервов");
});
