import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACTION_CEILING_MS, IDLE_MAX_WAIT_MS, createActionGate, createUrlQueue, onUrlChange, type ParamsPatch, type Timers,
} from "./action-gate.ts";

/** Ручные часы: `tick(ms)` запускает созревшие таймеры. */
function fakeTimers() {
  let now = 0;
  let id = 0;
  const jobs = new Map<number, { at: number; fn: () => void }>();
  const timers: Timers = {
    set: (fn, ms) => {
      jobs.set(++id, { at: now + ms, fn });
      return id;
    },
    clear: (h) => void jobs.delete(h as number),
  };
  const tick = (ms: number) => {
    now += ms;
    for (const [k, j] of [...jobs].sort((a, b) => a[1].at - b[1].at)) {
      if (j.at <= now && jobs.has(k)) {
        jobs.delete(k);
        j.fn();
      }
    }
  };
  return { timers, tick, size: () => jobs.size };
}

function setup(path = "/crm/hall") {
  const t = fakeTimers();
  const gate = createActionGate(t.timers, 15_000);
  let current = path;
  const writes: ParamsPatch[] = [];
  const queue = createUrlQueue(gate, () => current, (p) => writes.push(p));
  return { ...t, gate, queue, writes, go: (p: string) => (current = p) };
}

test("idle: the write goes out at once", () => {
  const s = setup();
  s.queue.schedule({ view: "list" });
  assert.deepEqual(s.writes, [{ view: "list" }]);
  assert.equal(s.queue.pending(), false);
  // Следующая запись — снова сразу (флаг не залипает).
  s.queue.schedule({ view: null });
  assert.deepEqual(s.writes, [{ view: "list" }, { view: null }]);
});

test("waits for actions in flight and merges patches", () => {
  const s = setup();
  const end = s.gate.begin();
  s.queue.schedule({ view: "timeline" });
  s.queue.schedule({ date: "2026-11-30" });
  assert.equal(s.writes.length, 0);
  assert.equal(s.queue.pending(), true);
  end();
  assert.deepEqual(s.writes, [{ view: "timeline", date: "2026-11-30" }]);
  end(); // повторный конец ничего не ломает
  assert.equal(s.gate.idle(), true);
});

test("a hung action stops counting after the ceiling", () => {
  const s = setup();
  s.gate.begin(); // так и не закончится
  s.tick(14_999);
  assert.equal(s.gate.idle(), false);
  s.tick(1);
  assert.equal(s.gate.idle(), true);
  s.queue.schedule({ view: "list" });
  assert.deepEqual(s.writes, [{ view: "list" }], "next write is not delayed by the hung action");
});

test("the write waits for a slow action (12 s), but not past the 15 s ceiling", () => {
  assert.ok(IDLE_MAX_WAIT_MS >= ACTION_CEILING_MS, "max wait is never shorter than the action ceiling");
  const s = setup();
  s.gate.begin(); // слабый Wi-Fi: действие идёт 12 с
  s.queue.schedule({ view: "list" });
  s.tick(11_999);
  assert.equal(s.writes.length, 0, "no write in the middle of a slow action");
  s.tick(3_000);
  assert.equal(s.writes.length, 0);
  s.tick(1_000); // 15 с: потолок действия
  assert.deepEqual(s.writes, [{ view: "list" }]);
});

test("left the page before the write: it is dropped", () => {
  const s = setup();
  const end = s.gate.begin();
  s.queue.schedule({ view: "list" });
  s.go("/crm/guests");
  end();
  assert.deepEqual(s.writes, []);
  assert.equal(s.queue.pending(), false);
});

test("cancel (unmount, Back, outside navigation) drops the queued write and its timer", () => {
  const s = setup();
  const end = s.gate.begin();
  s.queue.schedule({ view: "list" });
  s.queue.cancel();
  assert.equal(s.queue.pending(), false);
  end();
  s.tick(20_000);
  assert.deepEqual(s.writes, []);
  assert.equal(s.size(), 0, "no timers left");
});

test("URL change: the echo of our own write is ignored while another write waits; anything else wins", () => {
  // Хостес переключила вид дважды подряд: первая запись ушла, вторая ждёт действия.
  assert.equal(onUrlChange(true, "view=list", "view=list"), "ignore", "echo of the first write does not roll the screen back");
  // Переход снаружи (ссылка с другим адресом, «Назад») главнее ожидающей записи.
  assert.equal(onUrlChange(true, "view=timeline", "view=list"), "cancel-and-adopt");
  assert.equal(onUrlChange(true, "", null), "cancel-and-adopt");
  // Без ожидающей записи — просто принять адрес, в том числе и своё эхо.
  assert.equal(onUrlChange(false, "view=list", "view=list"), "adopt");
});
