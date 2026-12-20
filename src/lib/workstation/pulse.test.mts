import { test } from "node:test";
import assert from "node:assert/strict";
import { HOME_BLOCKS } from "./home-blocks.ts";
import {
  BLOCK_SECTIONS,
  PULSE_SECTIONS,
  blocksForSections,
  createCoalescer,
  pulseConcerns,
  pulseSection,
  pulseTopic,
} from "./pulse.ts";

test("каждый блок зависит от раздела, каждый раздел кого-то обновляет", () => {
  for (const block of HOME_BLOCKS) assert.ok(BLOCK_SECTIONS[block].length > 0, block);
  // orders (заказы кассы) — не для блоков главной: его слушают экран «Резервов» и подсказки станции.
  for (const s of PULSE_SECTIONS) if (s !== "orders") assert.ok(blocksForSections([s]).length > 0, `раздел ${s} никого не обновляет`);
  assert.deepEqual(blocksForSections(["orders"]), []);
});

test("раздел → блоки", () => {
  assert.deepEqual(blocksForSections(["marks"]), ["shift"]);
  assert.deepEqual(blocksForSections(["attendance"]), ["shift"]);
  assert.deepEqual(blocksForSections(["shifts"]), ["shift"]);
  assert.deepEqual(blocksForSections(["sales"]), ["metrics"]);
  assert.deepEqual(blocksForSections(["tasks"]), ["tasks"]);
  assert.deepEqual(blocksForSections(["reservations", "payouts"]), ["reservations", "payouts"]);
  assert.deepEqual(blocksForSections([]), []);
});

test("сообщение broadcast → раздел; чужое — null", () => {
  assert.equal(pulseSection({ s: "marks", id: "x" }), "marks");
  assert.equal(pulseSection({ type: "broadcast", event: "pulse", payload: { s: "sales" } }), "sales");
  assert.equal(pulseSection({ s: "venue_pulse" }), null);
  assert.equal(pulseSection(null), null);
  assert.equal(pulseSection("marks"), null);
  assert.equal(pulseTopic("v1"), "station:pulse:v1");
});

test("касается ли пульс блока; null — перечитать всех", () => {
  assert.equal(pulseConcerns("marks", BLOCK_SECTIONS.shift), true);
  assert.equal(pulseConcerns("sales", BLOCK_SECTIONS.shift), false);
  assert.equal(pulseConcerns(null, BLOCK_SECTIONS.tasks), true);
  assert.equal(pulseConcerns(null, []), false);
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
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};

/** Чтение, которое заканчиваем сами. */
function gatedRun() {
  const state = { runs: 0, active: 0, maxActive: 0, release: () => {} };
  const run = () =>
    new Promise<void>((resolve) => {
      state.runs += 1;
      state.active += 1;
      state.maxActive = Math.max(state.maxActive, state.active);
      state.release = () => {
        state.active -= 1;
        resolve();
      };
    });
  return { state, run };
}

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
  const { state, run } = gatedRun();
  const c = createCoalescer(run, 300, clock.timers);
  c.trigger();
  clock.advance(300);
  await flush();
  assert.equal(state.runs, 1);
  for (let i = 0; i < 3; i++) {
    c.trigger();
    clock.advance(300);
  }
  await flush();
  assert.equal(state.runs, 1, "параллельного чтения нет");
  state.release();
  await flush();
  assert.equal(state.runs, 2, "одно повторное чтение");
  state.release();
  await flush();
  assert.equal(state.runs, 2);
  assert.equal(state.maxActive, 1);
});

test("опрос, повтор и пульс делят одно чтение в полёте", async () => {
  const clock = manualTimers();
  const { state, run } = gatedRun();
  const c = createCoalescer(run, 300, clock.timers);
  const first = c.now(); // опрос
  await flush();
  assert.equal(state.runs, 1);
  // Во время чтения: «Повторить», ещё опрос и пульс.
  const retry = c.now();
  const poll = c.now();
  c.trigger();
  clock.advance(300);
  await flush();
  assert.equal(state.runs, 1, "второе чтение не началось параллельно");
  let retryDone = false;
  void retry.then(() => (retryDone = true));
  state.release();
  await first;
  await flush();
  assert.equal(state.runs, 2, "всё накопленное — одно повторное чтение");
  assert.equal(retryDone, false, "повтор ждёт своё (повторное) чтение");
  state.release();
  await Promise.all([retry, poll]);
  assert.equal(state.runs, 2);
  assert.equal(state.maxActive, 1);
});

test("now() снимает отложенный пульс: чтение одно", async () => {
  const clock = manualTimers();
  let runs = 0;
  const c = createCoalescer(async () => void (runs += 1), 300, clock.timers);
  c.trigger();
  await c.now();
  clock.advance(300);
  await flush();
  assert.equal(runs, 1);
});

test("ошибка чтения не ломает следующие; после dispose — тишина", async () => {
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
  await assert.rejects(c.now());
  c.trigger();
  clock.advance(300);
  await flush();
  assert.equal(runs, 2);
  c.trigger();
  c.dispose();
  clock.advance(300);
  await flush();
  await c.now();
  assert.equal(runs, 2);
});
