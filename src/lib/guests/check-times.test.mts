import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCheckTimes } from "./check-times.ts";

test("полный чек: стол и оба времени", () => {
  const r = parseCheckTimes(7, {
    id: 7,
    table: { id: 12, title: "5" },
    tableOrderCreateTime: 1764622800000,
    createDate: "2025-12-01T22:10:00+03:00",
  });
  assert.deepEqual(r, {
    orderId: 7,
    openedAt: new Date(1764622800000).toISOString(),
    closedAt: "2025-12-01T19:10:00.000Z",
    tableId: 12,
    tableTitle: "5",
  });
});

test("чек в обёртке data и без стола", () => {
  const r = parseCheckTimes(7, { data: { id: 7, table: null, createDate: 1764622800000 } });
  assert.equal(r.tableId, null);
  assert.equal(r.tableTitle, null);
  assert.equal(r.openedAt, null);
  assert.equal(r.closedAt, new Date(1764622800000).toISOString());
});

test("null (чека нет в Quick Resto) — все поля null", () => {
  assert.deepEqual(parseCheckTimes(7, null), {
    orderId: 7, openedAt: null, closedAt: null, tableId: null, tableTitle: null,
  });
});

test("чужой id в ответе — исключение", () => {
  assert.throws(() => parseCheckTimes(7, { id: 8 }), /Детали относятся к другому чеку/);
});

import { readCheckTimes } from "./check-times.ts";

const full = (id: number) => ({ id, table: { id: 1, title: "5" }, createDate: 1764622800000 });
function setup(opts: {
  ids: number[][];
  detail: (id: number, n: number) => unknown;
  alive?: boolean;
}) {
  type Row = Record<string, unknown>;
  const saved: Row[][] = [];
  const queue = [...opts.ids];
  const calls: Record<number, number> = {};
  const db = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === "crm_guest_check_times_next") return { data: queue.shift() ?? [], error: null };
      saved.push(args.p_rows as Row[]);
      return { data: (args.p_rows as Row[]).length, error: null };
    },
  };
  const source = {
    detailOrNull: async (id: number) => {
      calls[id] = (calls[id] ?? 0) + 1;
      const r = opts.detail(id, calls[id]);
      if (r instanceof Error) throw r;
      return r as Record<string, unknown> | null;
    },
    guestGroups: async () => {
      if (opts.alive === false) throw new Error("down");
      return [];
    },
  };
  const counts = { checkTimes: 0, checkTimesEmpty: 0, checkTimesBroken: 0 };
  return { db, source, counts, saved };
}
const noSleep = async () => {};

test("пустая очередь — ничего", async () => {
  const t = setup({ ids: [[]], detail: () => null });
  await readCheckTimes(t.db, t.source, { venueId: "v" }, Date.now() + 60_000, t.counts, noSleep);
  assert.equal(t.saved.length, 0);
});

test("429: прочитанное записывается, ошибка пробрасывается", async () => {
  const t = setup({ ids: [[1, 2]], detail: (id) => (id === 1 ? full(1) : new Error("429")) });
  await assert.rejects(
    readCheckTimes(t.db, t.source, { venueId: "v" }, Date.now() + 60_000, t.counts, noSleep),
    /429/,
  );
  assert.equal(t.saved.length, 1);
  assert.equal(t.saved[0].length, 1);
  assert.equal(t.counts.checkTimes, 1);
});

test("время кончилось посреди пачки — читаем сколько успели и выходим", async () => {
  const t = setup({ ids: [[1, 2, 3], [4]], detail: (id) => full(id) });
  let clock = 0;
  const src = {
    ...t.source,
    detailOrNull: async (id: number) => {
      const r = await t.source.detailOrNull(id);
      clock += 1_000; // каждое чтение «длится» секунду
      return r;
    },
  };
  // Запас 3 с: после двух чтений (clock = 2000) до конца ровно запас — стоп.
  await readCheckTimes(t.db, src, { venueId: "v" }, 5_000, t.counts, noSleep, () => clock);
  assert.equal(t.saved.length, 1);
  assert.deepEqual(t.saved[0].map((r) => r.orderId), [1, 2]);
});

test("500, затем успех на повторе — записывается настоящая строка", async () => {
  const t = setup({ ids: [[1], []], detail: (id, n) => (n === 1 ? null : full(id)) });
  await readCheckTimes(t.db, t.source, { venueId: "v" }, Date.now() + 60_000, t.counts, noSleep);
  assert.equal(t.saved[0][0].tableId, 1);
  assert.equal(t.counts.checkTimes, 1);
  assert.equal(t.counts.checkTimesEmpty, 0);
});

test("чека нет и Quick Resto отвечает — пустая строка записана", async () => {
  const t = setup({ ids: [[1], []], detail: () => null });
  await readCheckTimes(t.db, t.source, { venueId: "v" }, Date.now() + 60_000, t.counts, noSleep);
  assert.equal(t.saved[0][0].tableId, null);
  assert.equal(t.counts.checkTimesEmpty, 1);
  assert.equal(t.counts.checkTimes, 0);
});

test("Quick Resto не отвечает — пустые не пишутся, непустые пишутся, ошибка", async () => {
  const t = setup({ ids: [[1, 2]], detail: (id) => (id === 1 ? null : full(2)), alive: false });
  await assert.rejects(
    readCheckTimes(t.db, t.source, { venueId: "v" }, Date.now() + 60_000, t.counts, noSleep),
    /down/,
  );
  assert.equal(t.saved.length, 1);
  assert.deepEqual(t.saved[0].map((r) => r.orderId), [2]);
});

test("чужой id в ответе — пустая строка после проверки связи, считается", async () => {
  const t = setup({ ids: [[1], []], detail: () => ({ id: 99 }) });
  await readCheckTimes(t.db, t.source, { venueId: "v" }, Date.now() + 60_000, t.counts, noSleep);
  assert.equal(t.saved.length, 1);
  assert.equal(t.saved[0][0].tableId, null);
  assert.equal(t.counts.checkTimesBroken, 1);
  assert.equal(t.counts.checkTimesEmpty, 1);
});

test("чужой id и Quick Resto не отвечает — не записывается", async () => {
  const t = setup({ ids: [[1]], detail: () => ({ id: 99 }), alive: false });
  await assert.rejects(
    readCheckTimes(t.db, t.source, { venueId: "v" }, Date.now() + 60_000, t.counts, noSleep),
    /down/,
  );
  assert.equal(t.saved.length, 0);
});

test("чужой id первым в пачке: остальные тоже записаны", async () => {
  const t = setup({
    ids: [[1, 2], []],
    detail: (id) => (id === 1 ? { id: 99 } : full(id)),
  });
  await readCheckTimes(t.db, t.source, { venueId: "v" }, Date.now() + 60_000, t.counts, noSleep);
  assert.deepEqual(t.saved[0].map((r) => r.orderId).sort(), [1, 2]);
});
