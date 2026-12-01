import { test } from "node:test";
import assert from "node:assert/strict";
import { HOME_BLOCKS } from "./home-blocks.ts";
import {
  BLOCK_SECTIONS,
  PULSE_SECTIONS,
  ZERO_PULSE,
  blocksForSections,
  createCoalescer,
  mergePulse,
  parsePulse,
  pollInterval,
  pulseKey,
} from "./pulse.ts";

test("каждый блок главной зависит хотя бы от одного раздела пульса", () => {
  for (const block of HOME_BLOCKS) assert.ok(BLOCK_SECTIONS[block].length > 0, block);
  for (const s of PULSE_SECTIONS) assert.ok(blocksForSections([s]).length > 0, `раздел ${s} никого не обновляет`);
});

test("раздел → блоки", () => {
  assert.deepEqual(blocksForSections(["attendance"]), ["shift"]);
  assert.deepEqual(blocksForSections(["sales"]), ["metrics"]);
  assert.deepEqual(blocksForSections(["reservations", "payouts"]), ["reservations", "payouts"]);
  assert.deepEqual(blocksForSections([]), []);
});

test("строка пульса: числа и строки int8, мусор — null", () => {
  assert.deepEqual(parsePulse({ venue_id: "v", reservations: 3, tasks: "7", attendance: 0, payouts: 1, sales: 2 }), {
    reservations: 3,
    tasks: 7,
    attendance: 0,
    payouts: 1,
    sales: 2,
  });
  assert.equal(parsePulse(null), null);
  assert.equal(parsePulse({ reservations: 1 }), null);
  assert.equal(parsePulse({ ...ZERO_PULSE, sales: "x" }), null);
});

test("версии только растут: запоздавшее чтение не откатывает событие", () => {
  const a = { ...ZERO_PULSE, attendance: 5, sales: 2 };
  assert.equal(mergePulse(null, a), a);
  assert.equal(mergePulse(a, { ...ZERO_PULSE, attendance: 4 }), a, "старше — прежний объект");
  assert.equal(mergePulse(a, { ...a }), a, "то же — прежний объект");
  assert.deepEqual(mergePulse(a, { ...ZERO_PULSE, attendance: 6, sales: 1 }), { ...a, attendance: 6 });
});

test("ключ версий меняется только от своих разделов", () => {
  const a = { ...ZERO_PULSE, attendance: 5 };
  assert.equal(pulseKey(null, ["attendance"]), null);
  assert.equal(pulseKey(a, []), null);
  assert.equal(pulseKey(a, ["attendance"]), "5");
  assert.equal(pulseKey({ ...a, sales: 9 }, ["attendance"]), pulseKey(a, ["attendance"]));
  assert.notEqual(pulseKey({ ...a, attendance: 6 }, ["attendance"]), pulseKey(a, ["attendance"]));
});

test("опрос: 60 с без подписки, 180 с при живой", () => {
  assert.equal(pollInterval(false), 60_000);
  assert.equal(pollInterval(true), 180_000);
});

/** Ручные таймеры: время двигаем сами. */
function manualTimers() {
  let now = 0;
  let seq = 0;
  const queue = new Map<number, { at: number; fn: () => void }>();
  return {
    timers: {
      setTimeout: (fn: () => void, ms: number) => {
        seq += 1;
        queue.set(seq, { at: now + ms, fn });
        return seq;
      },
      clearTimeout: (h: unknown) => void queue.delete(h as number),
    },
    advance(ms: number) {
      now += ms;
      for (const [id, t] of [...queue].sort((x, y) => x[1].at - y[1].at)) {
        if (t.at <= now) {
          queue.delete(id);
          t.fn();
        }
      }
    },
  };
}
const flush = () => new Promise((r) => setImmediate(r));

test("шквал событий — одно чтение после паузы", async () => {
  const clock = manualTimers();
  let runs = 0;
  const c = createCoalescer(async () => void (runs += 1), 300, clock.timers);
  for (let i = 0; i < 50; i++) {
    c.trigger();
    clock.advance(10);
  }
  assert.equal(runs, 0);
  clock.advance(300);
  await flush();
  assert.equal(runs, 1);
});

test("события во время чтения — одно повторное чтение после него", async () => {
  const clock = manualTimers();
  let runs = 0;
  let release: () => void = () => {};
  const c = createCoalescer(
    () =>
      new Promise<void>((resolve) => {
        runs += 1;
        release = resolve;
      }),
    300,
    clock.timers,
  );
  c.trigger();
  clock.advance(300);
  await flush();
  assert.equal(runs, 1);
  // Три события, пока первое чтение не закончилось.
  for (let i = 0; i < 3; i++) {
    c.trigger();
    clock.advance(300);
  }
  await flush();
  assert.equal(runs, 1, "параллельного чтения нет");
  release();
  await flush();
  await flush();
  assert.equal(runs, 2, "одно повторное чтение");
  release();
  await flush();
  assert.equal(runs, 2);
});

test("ошибка чтения не ломает следующие события; после dispose — тишина", async () => {
  const clock = manualTimers();
  let runs = 0;
  const c = createCoalescer(
    async () => {
      runs += 1;
      throw new Error("сеть");
    },
    300,
    clock.timers,
  );
  c.trigger();
  clock.advance(300);
  await flush();
  c.trigger();
  clock.advance(300);
  await flush();
  assert.equal(runs, 2);
  c.trigger();
  c.dispose();
  clock.advance(300);
  await flush();
  assert.equal(runs, 2);
});
