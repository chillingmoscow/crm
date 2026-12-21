import { test } from "node:test";
import assert from "node:assert/strict";

import { masterDepartmentIds } from "./writeoff-pool-suggestion.ts";

test("группа мастеров в правилах: по ID группы или названию, версия на дату акта", () => {
  const versions = [
    { version: 1, valid_from: "2026-01-01", groups: [{ id: "masters", name: "Мастера", departmentIds: ["d1"] }] },
    { version: 2, valid_from: "2026-11-01", groups: [{ id: "g7", name: "Кальянные  мастера", departmentIds: ["d2"] }, { id: "bar", name: "Бар", departmentIds: ["d3"] }] },
    { version: 3, valid_from: "2027-01-01", groups: [] },
  ];
  assert.deepEqual(masterDepartmentIds(versions, "2026-10-31"), ["d1"]);
  assert.deepEqual(masterDepartmentIds(versions, "2026-11-15"), ["d2"]);
  assert.deepEqual(masterDepartmentIds(versions, "2027-02-01"), []);
  assert.deepEqual(masterDepartmentIds(versions, "2025-12-31"), []);
});
