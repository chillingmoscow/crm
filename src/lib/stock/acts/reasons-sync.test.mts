import { test } from "node:test";
import assert from "node:assert/strict";
import { diffReasons, type CurrentReason } from "./reasons-sync.ts";

const cur = (over: Partial<CurrentReason> & { externalId: number }): CurrentReason => ({
  title: "Бой посуды",
  withdraw: true,
  deleted: false,
  hidden: false,
  photoRequired: true,
  ...over,
});

const inc = (id: number, description: string, over = {}) => ({
  id,
  description,
  withdrawFromStore: true,
  deleted: false,
  ...over,
});

test("изменённое название обновляется, hidden и photoRequired сохраняются", () => {
  const r = diffReasons(
    [cur({ externalId: 8, title: "Бой", hidden: true, photoRequired: false })],
    [inc(8, "Бой посуды")],
  );
  assert.deepEqual(r.upserts, [
    { externalId: 8, title: "Бой посуды", withdraw: true, deleted: false, hidden: true, photoRequired: false },
  ]);
  assert.equal(r.unchanged, 0);
});

test("без изменений — в unchanged", () => {
  const r = diffReasons([cur({ externalId: 8 })], [inc(8, "Бой посуды")]);
  assert.deepEqual(r.upserts, []);
  assert.equal(r.unchanged, 1);
});

test("новая «Расходные материалы» — без обязательного фото, прочие новые — с фото", () => {
  const r = diffReasons([], [inc(13, "Расходные материалы"), inc(7, "Прочее")]);
  assert.equal(r.upserts.find((u) => u.externalId === 13)?.photoRequired, false);
  assert.equal(r.upserts.find((u) => u.externalId === 7)?.photoRequired, true);
  assert.ok(r.upserts.every((u) => u.hidden === false));
});

test("withdraw и deleted подхватываются из Quick Resto", () => {
  const r = diffReasons(
    [cur({ externalId: 2, title: "Ошибка официанта" })],
    [inc(2, "Ошибка официанта", { withdrawFromStore: false, deleted: true })],
  );
  assert.equal(r.upserts[0].withdraw, false);
  assert.equal(r.upserts[0].deleted, true);
});
