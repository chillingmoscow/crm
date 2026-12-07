import { test } from "node:test";
import assert from "node:assert/strict";
import { backOrderIds, historyEvents, newestNumbers, transferredFrom } from "./order-history.ts";

const ds = (...objects: unknown[]) => ({ ds: objects.map((object) => ({ object })) });
const moved = "Открыт заказ 7 (QDR786) после переноса с 6 (ENQ382) гостей:\nГость 1 (был Гость 1):";

test("номер на терминале → id заказа бэк-офиса", () => {
  const ids = backOrderIds(ds({ identifierForClient: "QDR786", id: 5 }, { identifierForClient: "", id: 6 }));
  assert.deepEqual([...ids!], [["QDR786", 5]]);
  assert.equal(backOrderIds({}), null);
});

test("перенос: старый номер из события openTableOrderByTransfer", () => {
  const events = historyEvents(ds({ historyType: "openTableOrderByTransfer", summary: moved }))!;
  assert.equal(transferredFrom(events, "QDR786"), "ENQ382");
});

test("название стола со скобками и буквами не мешает", () => {
  const events = historyEvents(
    ds({ historyType: "openTableOrderByTransfer", summary: "Открыт заказ Bar (DFZ348) после переноса с VIP (2) (HHI382) гостей:" }),
  )!;
  assert.equal(transferredFrom(events, "DFZ348"), "HHI382");
});

test("не перенос, чужой номер или непонятный текст — null", () => {
  assert.equal(transferredFrom(historyEvents(ds({ historyType: "other", summary: moved }))!, "QDR786"), null);
  assert.equal(transferredFrom(historyEvents(ds({ historyType: "openTableOrderByTransfer", summary: moved }))!, "AAA111"), null);
  assert.equal(transferredFrom(historyEvents(ds({ historyType: "openTableOrderByTransfer", summary: "Открыт заказ" }))!, "QDR786"), null);
  assert.equal(historyEvents({ error: 1 }), null);
});

test("номера открытых заказов публичного ответа — новые первыми", () => {
  assert.deepEqual(
    newestNumbers([
      { identifierForClient: "A", openTime: "2026-12-07T10:00:00Z" },
      { identifierForClient: "B", openTime: "2026-12-07T12:00:00Z" },
      { openTime: "2026-12-07T13:00:00Z" },
    ]),
    ["B", "A"],
  );
  assert.deepEqual(newestNumbers(null), []);
});
