import assert from "node:assert/strict";
import test from "node:test";

import { quickRestoTablesOf } from "./quickresto-tables-parse.ts";

test("quickRestoTablesOf: halls, deleted tables and junk skipped", () => {
  const scheme = {
    tables: [{ id: 1, title: "Стол 1", deleted: true }],
    webHalls: [
      { id: 1, title: "Основной зал", tables: [{ id: 7, title: "1" }, { id: 1, title: "Стол 1", deleted: true }, { id: "x" }] },
      { id: 4, title: "Веранда", tables: [{ id: 19, title: "13" }] },
      { id: 9, title: "Старый", deleted: true, tables: [{ id: 30, title: "30" }] },
    ],
  };
  assert.deepEqual(quickRestoTablesOf(scheme), [
    { id: 7, title: "1", hall: "Основной зал" },
    { id: 19, title: "13", hall: "Веранда" },
  ]);
  assert.deepEqual(quickRestoTablesOf(null), []);
});
