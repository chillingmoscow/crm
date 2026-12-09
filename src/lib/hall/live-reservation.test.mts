import { test } from "node:test";
import assert from "node:assert/strict";
import { changedSince, joinTarget, liveRevision, noticeSlow, within } from "./live-reservation.ts";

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

test("команда без ответа: предупреждаем, но отказом не объявляем — ждём настоящий ответ", async () => {
  const log: string[] = [];
  let answer!: (v: string) => void;
  const run = noticeSlow(() => new Promise<string>((resolve) => { answer = resolve; }), () => {
    log.push("warn");
    return () => log.push("clear");
  }, 10);
  const result = run().then((v) => log.push(v));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(log, ["warn"], "кнопка всё ещё ждёт");
  answer("ok");
  await result;
  assert.deepEqual(log, ["warn", "clear", "ok"]);
});

test("быстрый ответ — без предупреждения; поздний сбой доходит как есть и убирает предупреждение", async () => {
  const log: string[] = [];
  const warn = () => {
    log.push("warn");
    return () => log.push("clear");
  };
  assert.equal(await noticeSlow(async (x: number) => x * 2, warn, 10)(4), 8);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(log, []);
  const late = noticeSlow(() => new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Нет связи")), 30)), warn, 5);
  await assert.rejects(late(), /Нет связи/);
  assert.deepEqual(log, ["warn", "clear"]);
});

test("повтор «Подсадить»: не дошло или уже записано — то же число; состав поменяли — спросить", () => {
  assert.deepEqual(joinTarget(undefined, 2, 2), { from: 2, to: 4 });
  const first = { from: 2, to: 4 };
  assert.deepEqual(joinTarget(first, 2, 2), first, "не записалось");
  assert.deepEqual(joinTarget(first, 4, 2), first, "записалось, второй раз не прибавляем");
  assert.equal(joinTarget(first, 5, 2), null, "за столом уже другое число");
});
