import assert from "node:assert/strict";
import { test } from "node:test";

import { changeList, changeTexts } from "./change-list.ts";

const day = (_field: string, value: unknown) => String(value ?? "—").slice(0, 10);

test("равные значения скрыты, пустое и отсутствующее — одно и то же", () => {
  const details = {
    changes: [
      { field: "name", old: "Бар", new: "Бар" },
      { field: "note", old: null },
      { field: "days", old: [1, 2], new: [1, 2] },
      { field: "title", old: "Бар", new: "Кухня" },
    ],
  };
  assert.deepEqual(changeList(details), [{ field: "title", old: "Бар", new: "Кухня" }]);
});

test("ноль, «нет» и пустая строка не равны пустому значению", () => {
  const changes = [
    { field: "rate", old: null, new: 0 },
    { field: "active", old: null, new: false },
    { field: "note", old: null, new: "" },
  ];
  assert.equal(changeList({ changes }).length, 3);
});

test("разные значения с одинаковым текстом остаются и помечены", () => {
  const [change] = changeList({
    changes: [{ field: "deleted_at", old: "2026-09-05T10:00:00Z", new: "2026-09-05T18:00:00Z" }],
  });
  assert.ok(change);
  assert.deepEqual(changeTexts(change, day), { before: "2026-09-05", after: "2026-09-05", same: true });
});

test("разный текст — обычное «было → стало»", () => {
  const texts = changeTexts({ field: "starts_on", old: "2026-09-05", new: "2026-09-06" }, day);
  assert.deepEqual(texts, { before: "2026-09-05", after: "2026-09-06", same: false });
});

test("мусор в changes не роняет журнал", () => {
  assert.deepEqual(changeList({}), []);
  assert.deepEqual(changeList({ changes: "нет" }), []);
  assert.deepEqual(changeList({ changes: [null, { old: 1, new: 2 }, { field: "", old: 1, new: 2 }] }), []);
});
