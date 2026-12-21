import { test } from "node:test";
import assert from "node:assert/strict";
import { payerHint } from "./payer-hint.ts";

const rules = { teamReasons: ["Бой посуды"], masterReasons: ["Кальянные мастера"] };
const base = {
  reasonTitle: null as string | null,
  rules,
  mastersDepartmentId: "dep-1" as string | null,
};

test("причина команды — общий пул, регистр не важен", () => {
  assert.deepEqual(payerHint({ ...base, reasonTitle: " бой ПОСУДЫ " }), {
    pool: "shared",
    key: null,
  });
});

test("причина мастеров — подразделение, если оно однозначно", () => {
  assert.deepEqual(payerHint({ ...base, reasonTitle: "Кальянные мастера" }), {
    pool: "department",
    key: "dep-1",
  });
  assert.deepEqual(
    payerHint({ ...base, reasonTitle: "Кальянные мастера", mastersDepartmentId: null }),
    { pool: null, key: null },
  );
});

test("неизвестная причина и её отсутствие — не разносится", () => {
  assert.deepEqual(payerHint({ ...base, reasonTitle: "Прочее" }), {
    pool: "excluded",
    key: null,
  });
  assert.deepEqual(payerHint(base), { pool: "excluded", key: null });
});
