import { test } from "node:test";
import assert from "node:assert/strict";
import {
  adoptOwner, clearAllDrafts, clearDraft, markDraftsForRestore, ownerKey, readDraft, RESTORE_MAX_AGE_MS, takeRestoreMarks, writeDraft, type DraftStorage,
} from "./drafts.ts";

const ME = ownerKey({ userId: "u1", venueId: "v1", station: false });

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
  writeDraft(s, "hall.booking", "/crm/hall", { step: 3, tableIds: ["t1"] }, 1_000, ME);
  assert.equal(markDraftsForRestore(s, 2_000), 1);
  const got = takeRestoreMarks(s, "/crm/hall", 3_000, ME);
  assert.deepEqual(got.get("hall.booking"), { step: 3, tableIds: ["t1"] });
  // Отметка снята: следующая загрузка страницы форму не открывает.
  assert.equal(takeRestoreMarks(s, "/crm/hall", 4_000, ME).size, 0);
});

test("закрытая форма не восстанавливается", () => {
  const s = memory();
  writeDraft(s, "hall.seat", "/crm/hall", { party: 2 }, 1_000, ME);
  clearDraft(s, "hall.seat");
  assert.equal(markDraftsForRestore(s, 2_000), 0);
  assert.equal(takeRestoreMarks(s, "/crm/hall", 3_000, ME).size, 0);
});

test("черновик другой страницы и старая отметка не всплывают", () => {
  const s = memory();
  writeDraft(s, "guest.page", "/crm/guests/a", { draft: { name: "А" } }, 1_000, ME);
  markDraftsForRestore(s, 2_000);
  assert.equal(takeRestoreMarks(s, "/crm/guests/b", 3_000, ME).size, 0);

  writeDraft(s, "hall.edit", "/crm/hall", { reservationId: "r" }, 1_000, ME);
  markDraftsForRestore(s, 2_000);
  assert.equal(takeRestoreMarks(s, "/crm/hall", 2_000 + RESTORE_MAX_AGE_MS + 1, ME).size, 0);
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
  writeDraft(broken, "hall.booking", "/crm/hall", {}, 1, ME);
  assert.equal(markDraftsForRestore(broken, 2), 0);
  assert.equal(takeRestoreMarks(broken, "/crm/hall", 3, ME).size, 0);
});

test("черновик другого человека или заведения не возвращается", () => {
  const s = memory();
  writeDraft(s, "hall.booking", "/crm/hall", { request: "key-1" }, 1_000, ME);
  markDraftsForRestore(s, 2_000);
  const other = ownerKey({ userId: "u2", venueId: "v1", station: true });
  assert.equal(takeRestoreMarks(s, "/crm/hall", 3_000, other).size, 0, "ключ запроса не уходит от чужого имени");

  writeDraft(s, "hall.booking", "/crm/hall", { request: "key-1" }, 1_000, ME);
  markDraftsForRestore(s, 2_000);
  assert.equal(takeRestoreMarks(s, "/crm/hall", 3_000, ownerKey({ userId: "u1", venueId: "v2", station: false })).size, 0);
  assert.equal(takeRestoreMarks(s, "/crm/hall", 3_000, null).size, 0, "никто не вошёл — ничего");
});

test("смена владельца вкладки стирает все черновики и отметки", () => {
  const s = memory();
  assert.equal(adoptOwner(s, ME), false, "первый вход — стирать нечего");
  writeDraft(s, "hall.booking", "/crm/hall", { a: 1 }, 1_000, ME);
  markDraftsForRestore(s, 2_000);
  assert.equal(adoptOwner(s, ME), false, "тот же человек — черновики целы");
  assert.equal(takeRestoreMarks(s, "/crm/hall", 3_000, ME).size, 1);

  writeDraft(s, "hall.booking", "/crm/hall", { a: 1 }, 1_000, ME);
  markDraftsForRestore(s, 2_000);
  assert.equal(adoptOwner(s, ownerKey({ userId: "u2", venueId: "v1", station: true })), true);
  assert.equal([...s.map.keys()].filter((k) => k.startsWith("sheerly:draft:") || k === "sheerly:draft-restore").length, 0);

  writeDraft(s, "guest.page", "/crm/guests/a", {}, 1_000, ME);
  clearAllDrafts(s);
  assert.equal([...s.map.keys()].filter((k) => k.startsWith("sheerly:draft:")).length, 0, "выход — всё стёрто");
});

test("ввод закрытой формы: тот же владелец на любой странице, чужой и старый — нет, смена владельца стирает", () => {
  const s = memory();
  adoptOwner(s, ME);
  writeDraft(s, "stock.act.kept", "/stock/acts", { lines: 1 }, 1_000, ME);
  assert.deepEqual(readDraft(s, "stock.act.kept", ME, 2_000, 10_000), { lines: 1 });
  assert.equal(readDraft(s, "stock.act.kept", ME, 20_000, 10_000), null, "старше срока");
  assert.equal(readDraft(s, "stock.act.kept", null, 2_000, 10_000), null, "никто не вошёл");
  const other = ownerKey({ userId: "u2", venueId: "v1", station: true });
  assert.equal(readDraft(s, "stock.act.kept", other, 2_000, 10_000), null, "другой человек");
  // В отметки выкатки ввод закрытой формы не попадает, если форма не открыта.
  assert.equal(markDraftsForRestore(s, 2_000, ["stock.act"]), 0);
  adoptOwner(s, other);
  assert.equal(readDraft(s, "stock.act.kept", other, 2_000, 10_000), null);
  assert.equal(s.map.has("sheerly:draft:stock.act.kept"), false);
});
