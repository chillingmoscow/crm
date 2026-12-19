import { test } from "node:test";
import assert from "node:assert/strict";
import { scanPages } from "./paging.ts";

const pages = (data: number[][]) => async (start: number) => {
  void start;
  return data.shift() ?? [];
};

test("короткая непустая страница не останавливает чтение", async () => {
  const starts: number[] = [];
  const data = [[1, 2], [3], [4, 5]];
  const r = await scanPages(
    async (start) => {
      starts.push(start);
      return data.shift() ?? [];
    },
    { pageSize: 150, maxPages: 10 },
  );
  assert.deepEqual(r.rows, [1, 2, 3, 4, 5]);
  assert.equal(r.stopped, "empty");
  assert.deepEqual(starts, [0, 150, 300, 450]);
});

test("пустая страница останавливает", async () => {
  const r = await scanPages(pages([[1], []]), { pageSize: 10, maxPages: 10 });
  assert.equal(r.stopped, "empty");
  assert.deepEqual(r.rows, [1]);
});

test("потолок страниц останавливает", async () => {
  const r = await scanPages(async () => [1], { pageSize: 10, maxPages: 3 });
  assert.equal(r.stopped, "cap");
  assert.equal(r.rows.length, 3);
});

test("onPage останавливает досрочно", async () => {
  const r = await scanPages(pages([[1], [2], [3]]), {
    pageSize: 10,
    maxPages: 10,
    onPage: (rows) => rows.includes(2),
  });
  assert.equal(r.stopped, "early");
  assert.deepEqual(r.rows, [1, 2]);
});
