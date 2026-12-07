import { test } from "node:test";
import assert from "node:assert/strict";
import { probeRows } from "./open-orders-probe.ts";

const order = {
  id: 901,
  identifierForClient: "ABC123",
  openTime: "2026-12-07T16:28:25Z",
  tableOrderTotalMinusPayment: 2700,
  openGuestCount: 1,
  comment: "позвонить гостю",
  customerPhone: "+70000000000",
  longText: "x".repeat(65),
  table: { id: 12, title: "4", deleted: false },
  currentWaiter: { id: 7, title: "Официант" },
  customer: { id: 3, firstName: "Гость" },
};

test("probeRows keeps scalar order fields, table and waiter ids", () => {
  assert.deepEqual(probeRows([order]), [{
    fields: { id: 901, identifierForClient: "ABC123", openTime: "2026-12-07T16:28:25Z", tableOrderTotalMinusPayment: 2700, openGuestCount: 1 },
    tableId: 12, tableTitle: "4", waiterId: 7,
    objects: ["currentWaiter", "customer", "table"],
  }]);
});

test("probeRows never carries guest text", () => {
  const text = JSON.stringify(probeRows([order]));
  for (const secret of ["позвонить", "+7000", "Гость", "Официант", "xxxx"]) assert.equal(text.includes(secret), false, secret);
});

test("probeRows ignores a non-list and junk rows", () => {
  assert.deepEqual(probeRows({}), []);
  assert.deepEqual(probeRows([null, "x"]), []);
});
