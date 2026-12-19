import { test } from "node:test";
import assert from "node:assert/strict";
import { payerHint } from "./payer-hint.ts";

const rules = { teamReasons: ["Бой посуды"], masterReasons: ["Кальянные мастера"] };
const base = {
  myFault: false,
  authorEmployeeId: "emp-1",
  reasonTitle: null as string | null,
  rules,
  mastersDepartmentId: "dep-1" as string | null,
};

test("по моей вине — личный пул автора", () => {
  assert.deepEqual(payerHint({ ...base, myFault: true }), {
    pool: "personal",
    key: "emp-1",
  });
});

test("по моей вине без сотрудника — неопределённо", () => {
  assert.deepEqual(payerHint({ ...base, myFault: true, authorEmployeeId: null }), {
    pool: null,
    key: null,
  });
});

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
