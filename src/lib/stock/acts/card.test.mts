import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStockActCards, type CardSources } from "./card.ts";

const act = { id: "a1", kind: "writeoff", status: "pending", revision: 2, created_by: "u1", occurred_at: "2026-12-19T10:00:00Z", comment: null, payer_pool: null, payer_key: null, last_error: null };
const line = (id: string, position: number, reason: number | null) => ({
  id, act_id: "a1", position, product_id: "p" + id, product_name: "Позиция " + id, unit_name: "кг", quantity: "1.5", reason_external_id: reason,
});

function sources(over: Partial<CardSources> = {}): CardSources {
  return {
    acts: [act],
    lines: [line("l2", 2, 20), line("l1", 1, 10)],
    photos: [
      { act_id: "a1", line_id: "l2", file_id: "f2", position: 0 },
      { act_id: "a1", line_id: "l1", file_id: "f1b", position: 1 },
      { act_id: "a1", line_id: "l1", file_id: "f1a", position: 0 },
    ],
    docs: [
      { act_id: "a1", qr_number: "АС-1", deleted: false },
      { act_id: "a1", qr_number: "АС-0", deleted: true },
    ],
    authors: new Map([["u1", { name: "Иван Петров", avatarUrl: null }]]),
    reasons: new Map([[10, "Бой посуды"], [20, "Бой посуды"]]),
    fileUrls: new Map([["f1a", "/m/1a"], ["f1b", "/m/1b"], ["f2", "/m/2"]]),
    catalogPhotos: new Map([["pl1", "/c/1"]]),
    hint: null,
    ...over,
  };
}

test("карточка: порядок позиций и фото, номера Quick Resto, остаток неизвестен", () => {
  const [card] = buildStockActCards(sources());
  assert.deepEqual(card.lines.map((l) => l.id), ["l1", "l2"]);
  assert.equal(card.lines[0].quantity, 1.5);
  assert.equal(card.lines[0].catalogPhotoUrl, "/c/1");
  assert.equal(card.lines[0].storeBefore, null);
  assert.deepEqual(card.photos, [
    { fileId: "f1a", url: "/m/1a" },
    { fileId: "f1b", url: "/m/1b" },
    { fileId: "f2", url: "/m/2" },
  ]);
  assert.deepEqual(card.qrNumbers, ["АС-1"]);
  assert.equal(card.author.name, "Иван Петров");
  assert.equal(card.payer, null);
  assert.equal(card.lines[0].productId, "pl1");
  assert.equal(card.rejectReason, null);
});

test("причина отклонения попадает в карточку", () => {
  const [card] = buildStockActCards(sources({ acts: [{ ...act, status: "rejected", reject_reason: "Не то фото" }] }));
  assert.equal(card.rejectReason, "Не то фото");
});

test("подсказка плательщика: без правил пусто, с правилами — по причине", () => {
  const hint = {
    rules: { teamReasons: ["Бой посуды"], masterReasons: [] },
    mastersDepartmentId: null,
  };
  assert.deepEqual(buildStockActCards(sources())[0].payerHint, { pool: null, key: null });
  assert.deepEqual(buildStockActCards(sources({ hint }))[0].payerHint, { pool: "shared", key: null });
});

test("причина — одна на акт; у старого акта с разными — обе, а для правки её выбирают заново", () => {
  const one = buildStockActCards(sources({ lines: [line("l1", 1, 10), line("l2", 2, 10)] }))[0];
  assert.equal(one.reason, "Бой посуды");
  assert.equal(one.reasonExternalId, 10);
  const reasons = new Map([[10, "Бой посуды"], [20, "Прочее"]]);
  const two = buildStockActCards(sources({ reasons }))[0];
  assert.equal(two.reason, "Бой посуды, Прочее");
  assert.equal(two.reasonExternalId, null);
});

test("подсказка: старый акт с причинами на разных плательщиков — без подсказки", () => {
  const hint = {
    rules: { teamReasons: ["Бой посуды"], masterReasons: [] },
    mastersDepartmentId: null,
  };
  const reasons = new Map([[10, "Бой посуды"], [20, "Прочее"]]);
  assert.deepEqual(buildStockActCards(sources({ hint, reasons }))[0].payerHint, { pool: null, key: null });
});

test("выбранный плательщик попадает в карточку", () => {
  const [card] = buildStockActCards(sources({ acts: [{ ...act, payer_pool: "department", payer_key: "d1" }] }));
  assert.deepEqual(card.payer, { pool: "department", key: "d1" });
});

test("финальное ревью п. 10: автор удалён — «Удалённый сотрудник», подсказки по автору нет", () => {
  const [card] = buildStockActCards(
    sources({
      acts: [{ ...act, created_by: null }],
      hint: {
        rules: { teamReasons: [], masterReasons: [] },
        mastersDepartmentId: null,
          },
    }),
  );
  assert.deepEqual(card.author, { id: null, name: "Удалённый сотрудник", avatarUrl: null });
});
