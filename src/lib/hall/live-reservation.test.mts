import { test } from "node:test";
import assert from "node:assert/strict";
import { changedSince, liveRevision, within } from "./live-reservation.ts";

const r = (o: Partial<{ id: string; revision: number; state: string; startMin: number; tableIds: string[] }> = {}) =>
  ({ id: "a", revision: 3, state: "booked", startMin: 600, tableIds: ["t1"], ...o });

test("ревизия живого резерва: касса дописала гостей — форма шлёт свежую", () => {
  assert.equal(liveRevision([r({ revision: 5 })], r()), 5);
  assert.equal(liveRevision([r({ id: "b", revision: 9 })], r()), 3, "ушёл из дня — своя");
  assert.equal(liveRevision([r({ revision: 2 })], r()), 3, "экран отстал от своей записи — своя");
});

test("пока был открыт вопрос: посадили, изменили, сняли или всё по-прежнему", () => {
  assert.deepEqual(changedSince(r(), [r()]), { kind: "same", r: r() });
  assert.deepEqual(changedSince(r(), [r({ revision: 4 })]), { kind: "same", r: r({ revision: 4 }) });
  assert.deepEqual(changedSince(r(), []), { kind: "same", r: r() }, "нет в списке — решит база");
  assert.equal(changedSince(r(), [r({ state: "seated" })]).kind, "seated");
  assert.equal(changedSince(r(), [r({ state: "cancelled" })]).kind, "changed");
  assert.equal(changedSince(r(), [r({ startMin: 660 })]).kind, "changed");
  assert.equal(changedSince(r(), [r({ tableIds: ["t2"] })]).kind, "changed");
});

test("within: ответа нет в срок — ошибка с русским текстом, а не вечное ожидание", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hung = within(new Promise<number>(() => {}), 12_000);
  t.mock.timers.tick(12_000);
  await assert.rejects(hung, /не ответил/);
  assert.equal(await within(Promise.resolve(1), 12_000), 1);
});
