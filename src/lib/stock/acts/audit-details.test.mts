import { test } from "node:test";
import assert from "node:assert/strict";

import { actAuditDetails } from "./audit-details.ts";
import { makeAct, makeProcessingAct } from "./fakes.mts";

const doc = (id: string, qrNumber: string | null, deleted = false) => ({ id, qrNumber, deleted });

test("содержимое акта для журнала: номер живых документов, часы заведения, причина, позиции", () => {
  const act = makeAct({ occurredAt: Date.UTC(2026, 11, 23, 15, 5), comment: "Упал", docs: [doc("a", "АС1"), doc("b", "АС2", true)] });
  const d = actAuditDetails(act, "Europe/Moscow");
  assert.equal(d.number, "АС1");
  assert.equal(d.occurredAt, "2026-12-23 18:05");
  assert.equal(d.comment, "Упал");
  assert.equal(d.reasonTitle, act.reasons.get(act.lines[0].reasonExternalId).title);
  assert.equal((d.items as unknown[]).length, act.lines.length);
});

test("переработка: только то, что ввёл человек; номер — по названным документам", () => {
  const act = makeProcessingAct({ docs: [doc("a", "АП1"), doc("b", "АП2")] });
  const d = actAuditDetails(act, "Europe/Moscow", [act.docs[1]]);
  assert.equal(d.number, "АП2");
  assert.equal((d.items as unknown[]).length, 3);
  assert.ok(!("reasonTitle" in d));
});
