import assert from "node:assert/strict";
import { test } from "node:test";
import { fullDue, HISTORY_END, HISTORY_START, recentWindows, windowAt } from "./schedule.ts";
import { shiftDay } from "../banks/normalize.ts";
import { accountStatus, adeskHealth } from "./health.ts";
import type { AdeskMirror } from "./types.ts";

test("окна полного чтения идут подряд: без пропусков и пересечений, через год и февраль", () => {
  let from: string | null = HISTORY_START, previousTo: string | null = null, last = "", n = 0;
  while (from) {
    const w = windowAt(from, "2024-01-15", "2026-12-23");
    if (previousTo) assert.equal(w.from, shiftDay(previousTo, 1));
    assert.ok(w.from <= w.to);
    previousTo = w.to; last = w.to; from = w.next; n++;
  }
  assert.equal(last, HISTORY_END);
  assert.equal(n, 1 + 36 + 1);
});

test("обычный проход: прошлый месяц, текущий и всё позже", () => {
  assert.deepEqual(recentWindows("2027-01-05").map((w) => [w.from, w.to]), [["2026-12-01", "2026-12-31"], ["2027-01-01", "2027-01-31"], ["2027-02-01", HISTORY_END]]);
  // Последнее окно полного чтения — то же «всё позже»: его читает обычный проход.
  assert.equal(windowAt("2027-02-01", "2022-01-01", "2027-01-05").next, null);
});

test("полное чтение — раз в сутки в 05:00 по Москве", () => {
  assert.equal(fullDue(null, new Date()), true);
  const read = "2026-12-22T02:10:00Z"; // 05:10 МСК
  assert.equal(fullDue(read, new Date("2026-12-23T01:59:00Z")), false);
  assert.equal(fullDue(read, new Date("2026-12-23T02:01:00Z")), true);
  assert.equal(fullDue("2026-12-23T01:30:00Z", new Date("2026-12-23T02:01:00Z")), true);
});

test("состояние: важное раньше, «Работает» — только после сверки", () => {
  const now = new Date("2026-12-23T12:00:00Z"), ago = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();
  const m: AdeskMirror = { account_id: "a", enabled: true, full_next: null, full_read_at: ago(7), last_synced_at: ago(0.1), matched_at: ago(0.1), adesk_total: 2, our_total: 2, problem_since: null, last_error: null, error_kind: null, failing_since: null, created_at: ago(99) };
  const label = (over: Partial<AdeskMirror>) => adeskHealth({ ...m, ...over }, now).label;
  assert.equal(label({}), "Работает");
  assert.equal(label({ matched_at: null, created_at: ago(1) }), "Сверяется");
  assert.equal(label({ matched_at: ago(0.5) }), "Сверяется", "последний проход не сошёлся — уже не «Работает»");
  assert.equal(label({ matched_at: ago(4) }), "Не сверяется");
  const first = { full_read_at: null, last_synced_at: null, matched_at: null };
  assert.equal(label({ ...first, created_at: ago(1) }), "Загружается история");
  assert.equal(label(first), "Не обновляется", "первая загрузка не может идти часами");
  assert.match(adeskHealth({ ...m, last_error: "Причина.", error_kind: "data", failing_since: ago(4) }, now).alert ?? "", /трёх часов\. Причина\./);
  assert.equal(label({ problem_since: ago(1) }), "Не сходится");
  assert.equal(label({ last_error: "x", error_kind: "temporary", failing_since: ago(1) }), "Ждём ответа Adesk");
  assert.equal(label({ last_error: "x", error_kind: "temporary", failing_since: ago(4) }), "Не обновляется");
  assert.equal(label({ last_synced_at: ago(4) }), "Не обновляется");
  assert.equal(label({ last_error: "x", error_kind: "access", problem_since: ago(9) }), "Нет доступа");
  assert.equal(label({ enabled: false, error_kind: "access" }), "Выключено");
  assert.deepEqual([accountStatus({ amount: 1, our_amount: null }), accountStatus({ amount: 1.1, our_amount: 1.1 }), accountStatus({ amount: 1.1, our_amount: 1.11 })].map((s) => s.label), ["Ещё не сверяли", "Сходится", "Не сходится"]);
});
