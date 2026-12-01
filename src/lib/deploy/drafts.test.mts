import { test } from "node:test";
import assert from "node:assert/strict";
import { clearDraft, markDraftsForRestore, RESTORE_MAX_AGE_MS, takeRestoreMarks, writeDraft, type DraftStorage } from "./drafts.ts";

function memory(): DraftStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

test("черновик открытой формы возвращается после перезагрузки на тот же адрес — один раз", () => {
  const s = memory();
  writeDraft(s, "hall.booking", "/crm/hall", { step: 3, tableIds: ["t1"] }, 1_000);
  assert.equal(markDraftsForRestore(s, 2_000), 1);
  const got = takeRestoreMarks(s, "/crm/hall", 3_000);
  assert.deepEqual(got.get("hall.booking"), { step: 3, tableIds: ["t1"] });
  // Отметка снята: следующая загрузка страницы форму не открывает.
  assert.equal(takeRestoreMarks(s, "/crm/hall", 4_000).size, 0);
});

test("закрытая форма не восстанавливается", () => {
  const s = memory();
  writeDraft(s, "hall.seat", "/crm/hall", { party: 2 }, 1_000);
  clearDraft(s, "hall.seat");
  assert.equal(markDraftsForRestore(s, 2_000), 0);
  assert.equal(takeRestoreMarks(s, "/crm/hall", 3_000).size, 0);
});

test("черновик другой страницы и старая отметка не всплывают", () => {
  const s = memory();
  writeDraft(s, "guest.page", "/crm/guests/a", { draft: { name: "А" } }, 1_000);
  markDraftsForRestore(s, 2_000);
  assert.equal(takeRestoreMarks(s, "/crm/guests/b", 3_000).size, 0);

  writeDraft(s, "hall.edit", "/crm/hall", { reservationId: "r" }, 1_000);
  markDraftsForRestore(s, 2_000);
  assert.equal(takeRestoreMarks(s, "/crm/hall", 2_000 + RESTORE_MAX_AGE_MS + 1).size, 0);
});

test("недоступное хранилище не ломает форму", () => {
  const broken: DraftStorage = {
    length: 0,
    key: () => {
      throw new Error("SecurityError");
    },
    getItem: () => {
      throw new Error("SecurityError");
    },
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
    removeItem: () => {
      throw new Error("SecurityError");
    },
  };
  writeDraft(broken, "hall.booking", "/crm/hall", {}, 1);
  assert.equal(markDraftsForRestore(broken, 2), 0);
  assert.equal(takeRestoreMarks(broken, "/crm/hall", 3).size, 0);
});
