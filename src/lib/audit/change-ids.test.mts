import assert from "node:assert/strict";
import test from "node:test";

import { collectChangeIds, collectChangeRefs, resolveChangeIds, resolveChangeRefs } from "./change-ids.ts";

const details = {
  changes: [
    { field: "name", old: "Касса", new: "Касса бара" },
    { field: "group_id", old: null, new: "g1" },
    { field: "group_id", old: "g2", new: "g3" },
  ],
};

test("collectChangeIds: только id нужного поля, пустые пропускаются", () => {
  assert.deepEqual(collectChangeIds(details, "group_id"), ["g1", "g2", "g3"]);
  assert.deepEqual(collectChangeIds({}, "group_id"), []);
  assert.deepEqual(collectChangeIds(null, "group_id"), []);
});

test("resolveChangeIds: названия вместо id, удалённая — подписью", () => {
  const names = new Map([
    ["g1", "Банк"],
    ["g3", "Резервы"],
  ]);
  const out = resolveChangeIds(details, "group_id", names, "удалённая группа");
  assert.deepEqual(out.changes, [
    { field: "name", old: "Касса", new: "Касса бара" },
    { field: "group_id", old: null, new: "Банк" },
    { field: "group_id", old: "удалённая группа", new: "Резервы" },
  ]);
  // Исходные данные не меняются.
  assert.equal((details.changes[1] as { new: string }).new, "g1");
});

test("resolveChangeIds: без поля — тот же объект", () => {
  const plain = { changes: [{ field: "name", old: "А", new: "Б" }] };
  assert.equal(resolveChangeIds(plain, "group_id", new Map(), "—"), plain);
});

test("resolveChangeIds: названия не прочитались — удалённым не называем", () => {
  const plain = { changes: [{ field: "group_id", old: null, new: "g1" }] };
  assert.equal(resolveChangeIds(plain, "group_id", null, "Удалённая группа"), plain);
});

const LE = "11111111-1111-4111-8111-111111111111";
const GONE = "22222222-2222-4222-8222-222222222222";

test("collectChangeRefs: id по таблицам, готовые названия пропускаются", () => {
  const refs = collectChangeRefs([
    { changes: [{ field: "default_legal_entity_id", old: GONE, new: LE }] },
    { changes: [{ field: "to_legal_entity_id", old: null, new: LE }, { field: "bank_account_id", old: "Касса", new: "Сейф" }] },
    null,
  ]);
  assert.deepEqual([...refs], [["legal_entities", [GONE, LE]]]);
});

test("resolveChangeRefs: название юрлица, удалённое — «Удалённое юрлицо»", () => {
  const out = resolveChangeRefs(
    {
      changes: [
        { field: "default_legal_entity_id", old: GONE, new: LE },
        { field: "category_id", old: null, new: "Аренда" },
        { field: "name", old: "А", new: "Б" },
      ],
    },
    new Map([["legal_entities", new Map([[LE, "ООО «Ромашка»"]])]]),
  );
  assert.deepEqual(out.changes, [
    { field: "default_legal_entity_id", old: "Удалённое юрлицо", new: "ООО «Ромашка»" },
    { field: "category_id", old: null, new: "Аренда" },
    { field: "name", old: "А", new: "Б" },
  ]);
});

test("resolveChangeRefs: названия не прочитались — удалённым не называем", () => {
  const plain = { changes: [{ field: "default_legal_entity_id", old: null, new: LE }] };
  assert.deepEqual(resolveChangeRefs(plain, new Map()), plain);
});
