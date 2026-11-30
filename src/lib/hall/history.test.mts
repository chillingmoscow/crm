import { test } from "node:test";
import assert from "node:assert/strict";
import { reservationHistory } from "./history.ts";

const row = (id: string, code: string, at: string, details: Record<string, unknown>, actor: { name: string; gender?: string | null } | null) => ({
  id, action_code: `crm.reservation.${code}`, details, created_at: at, actor,
});

test("история резерва: от новых к старым, фразы с большой буквы и по полу автора", () => {
  const items = reservationHistory([
    row("2", "moved", "2026-11-29T19:10:00Z", { state: "seated", tables: ["5"], tablesBefore: ["4"] }, { name: "Олег Петров", gender: "male" }),
    row("1", "created", "2026-11-29T15:00:00Z", { tables: ["4"], after: { party_size: 3 } }, { name: "Анна Белова", gender: "female" }),
  ]);
  assert.deepEqual(items.map((i) => i.id), ["2", "1"]);
  assert.equal(items[1].text, "Создала резерв");
  assert.equal(items[1].actor, "Анна Белова");
  assert.equal(items[1].verb, "created");
  assert.match(items[0].text, /^Пересадил гостей/);
});

test("история резерва: автор неизвестен — двойное окончание и без имени; чужие коды не попадают", () => {
  const items = reservationHistory([
    row("1", "cancelled", "2026-11-29T15:00:00Z", {}, null),
    { id: "x", action_code: "crm.guest.updated", details: {}, created_at: "2026-11-29T16:00:00Z", actor: null },
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].text, "Отменил(а) резерв");
  assert.equal(items[0].actor, null);
});

test("история резерва: автозакрытие в конце дня — без автора, с пометкой и временем ухода", () => {
  const [item] = reservationHistory([
    row("1", "finished", "2026-11-29T05:00:00Z", { tables: ["4"], backdated: true, auto: true, leftBy: "closing", left: "02:00" }, null),
  ]);
  assert.equal(item.text, "Стол 4 закрыт автоматически в конце дня: ушли в 02:00 (закрытие заведения)");
  assert.equal(item.actor, null);
});
