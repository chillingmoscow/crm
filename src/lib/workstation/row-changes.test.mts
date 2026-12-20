import { test } from "node:test";
import assert from "node:assert/strict";

import { changedRowKeys, rowSignatures } from "./row-changes.ts";

type Row = { id: string; status: string; time: string };
const sig = (r: Row) => `${r.status}|${r.time}`;
const map = (rows: Row[]) => rowSignatures(rows, (r) => r.id, sig);

test("первый показ — ничего не подсвечиваем", () => {
  assert.deepEqual([...changedRowKeys(null, map([{ id: "a", status: "wait", time: "19:00" }]))], []);
});

test("новая строка и изменённая подписью — подсвечиваются; та же — нет; ушедшая — не считается", () => {
  const before = map([
    { id: "a", status: "wait", time: "19:00" },
    { id: "b", status: "wait", time: "20:00" },
    { id: "gone", status: "wait", time: "21:00" },
  ]);
  const after = map([
    { id: "a", status: "wait", time: "19:00" },
    { id: "b", status: "seated", time: "20:00" },
    { id: "c", status: "wait", time: "22:00" },
  ]);
  assert.deepEqual([...changedRowKeys(before, after)].sort(), ["b", "c"]);
});

test("перестановка строк без изменений — ничего не подсвечиваем", () => {
  const a = { id: "a", status: "wait", time: "19:00" };
  const b = { id: "b", status: "wait", time: "20:00" };
  assert.equal(changedRowKeys(map([a, b]), map([b, a])).size, 0);
});

test("пустые списки", () => {
  assert.equal(changedRowKeys(map([]), map([])).size, 0);
  assert.deepEqual([...changedRowKeys(map([]), map([{ id: "x", status: "s", time: "t" }]))], ["x"]);
});
