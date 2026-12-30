import assert from "node:assert/strict";
import test from "node:test";
import { accountType, followChoice, groupChoices, legalForm, nameKey, nameKeys, needsLook, proposeAccounts, proposeCategories, proposeContractors, type AdeskItem, type Choice, type OurItem } from "./mapping.ts";

const item = (adesk_id: number, name: string, over: Partial<AdeskItem> = {}): AdeskItem => ({ adesk_id, name, group: "", inn: null, operations: 1, last_date: null, ...over });
const our = (id: string, name: string, over: Partial<OurItem> = {}): OurItem => ({ id, name, group: "", inn: null, adesk_id: null, ...over });
const plain = (m: Map<number, { choice: string; reason: string }>) => Object.fromEntries([...m].map(([k, v]) => [k, `${v.choice} ${v.reason}`]));

test("имя сравнивается без вида, кавычек, пробелов и пояснений в скобках", () => {
  for (const s of ['ООО "РОМАШКА"', "Ромашка (Чай)", "оОО Ромашка", "Общество с ограниченной ответственностью «Ромашка»", "РОМ АШКА"]) assert.equal(nameKey(s), "ромашка");
  assert.equal(nameKey('Торговый Дом "Лён"'), nameKey('ООО "ТД "ЛЕН"'));
  assert.equal(nameKey("ИП Котов А. Б."), nameKey("Котов А.Б."));
  // Буквы вида внутри слова — часть имени.
  assert.equal(nameKey("Липа"), "липа");
  assert.equal(nameKey("Аорта"), "аорта");
  assert.equal(nameKey("(Прочее)"), "прочее");
  assert.deepEqual(nameKeys("ИП Котов А.Б. / Brand (Лёд) / КМ"), { main: "котоваб", aliases: ["brand", "км"] });
});

test("контрагент: ИНН важнее имени, разные ИНН не сводятся", () => {
  const p = plain(proposeContractors([
    item(1, "Совсем другое имя", { inn: "7700000001" }), item(2, "Ромашка", { inn: "7700000002" }), item(3, 'ООО "Ромашка"', { inn: "7700000003" }),
  ], [our("a", 'ООО "Ромашка"', { inn: "7700000001" })]));
  assert.deepEqual(p, { 1: "id:a inn", 2: "new:2 new", 3: "new:3 new" });
});

test("контрагент: повторы без ИНН присоединяются к записи с ИНН", () => {
  const p = plain(proposeContractors([item(1, "Ромашка (Чай)", { operations: 50 }), item(2, 'ООО "РОМАШКА"', { inn: "7700000002" }), item(3, "Ромашка / Daisy (Чай) / КМ"), item(4, "Daisy", { operations: 90 })], []));
  assert.deepEqual(p, { 1: "new:2 loose", 2: "new:2 new", 3: "new:2 loose", 4: "new:2 alias" });
});

test("контрагент: другое имя двух поставщиков ничьё", () => {
  const p = plain(proposeContractors([item(1, "ИП Котов / Пицца"), item(2, "ИП Белов / Пицца"), item(3, "Пицца", { operations: 9 })], []));
  assert.deepEqual(p, { 1: "new:1 new", 2: "new:2 new", 3: "new:3 new" });
});

test("контрагент: два наших с похожим именем — решает человек", () => {
  assert.deepEqual(plain(proposeContractors([item(1, "Ромашка")], [our("a", "ООО Ромашка", { inn: "7700000001" }), our("b", "ИП Ромашка", { inn: "770000000002" })])), { 1: "null many" });
});

test("контрагент: наш без ИНН — видно, с кем он уже связан", () => {
  const ours = [our("a", "Ромашка", { linked: [{ name: "Ромашка / Daisy", inn: "7700000001" }] })];
  const p = proposeContractors([item(1, "ИП Ромашка", { inn: "7700000002" }), item(2, "Другая", { inn: "7700000001" }), item(3, "Daisy")], ours);
  assert.deepEqual(plain(p), { 1: "new:1 new", 2: "id:a inn", 3: "id:a alias" });
});

test("контрагент: две организации с одним именем к нашему без ИНН, двое наших с одним ИНН — решает человек", () => {
  assert.deepEqual(plain(proposeContractors([item(1, "Ромашка", { inn: "7700000001" }), item(2, "Ромашка", { inn: "7700000002" })], [our("a", "Ромашка")])), { 1: "null many", 2: "null many" });
  assert.deepEqual(plain(proposeContractors([item(1, "Х", { inn: "7700000001" })], [our("a", "А", { inn: "7700000001" }), our("b", "Б", { inn: "7700000001" })])), { 1: "null many" });
  assert.deepEqual(plain(proposeContractors([item(1, "Ромашка", { inn: "7700000001" }), item(2, "Ромашка", { inn: "7700000002" }), item(3, "Ромашка")], [])), { 1: "new:1 new", 2: "new:2 new", 3: "null many" });
});

test("контрагент: имя совпало без пояснений или вид другой — проверить", () => {
  const p = plain(proposeContractors([item(1, "Иван (бармен)", { operations: 9 }), item(2, "Иван (повар)"), item(3, "ИП Восход", { operations: 9 }), item(4, "ООО Восход"), item(5, "Лён", { operations: 9 }), item(6, "ООО «ЛЕН»")], []));
  assert.deepEqual(p, { 1: "new:1 new", 2: "new:1 loose", 3: "new:3 new", 4: "new:3 loose", 5: "new:5 new", 6: "new:5 name" });
});

test("повторы идут за главной записью", () => {
  const own = (map: Record<number, Choice | null>) => (id: number) => map[id];
  assert.equal(followChoice(2, own({ 1: "id:x", 2: "new:1" })), "id:x");
  assert.equal(followChoice(3, own({ 1: "none", 2: "new:1", 3: "new:2" })), "none");
  assert.equal(followChoice(2, own({ 1: null, 2: "new:1" })), null);
  assert.equal(followChoice(2, own({ 1: "new:1", 2: "new:1" })), "new:1");
  assert.equal(followChoice(2, own({ 2: "new:1" })), null);
  // Круг: у всех одна и та же запись, и она сама в нём.
  for (const id of [1, 2, 3]) assert.equal(followChoice(id, own({ 1: "new:2", 2: "new:1", 3: "new:2" })), "new:1");
});

test("статья: у повтора с хвостом та же пара, что у его главной", () => {
  const items = [item(1, "Смена", { group: "income", operations: 9 }), item(2, "Смена - Банк", { group: "income", operations: 5 }), item(3, "Смена – банк", { group: "income" })];
  assert.deepEqual(plain(proposeCategories(items, [])), { 1: "new:1 new", 2: "new:1 alias", 3: "new:1 alias" });
  assert.deepEqual(plain(proposeCategories(items, [our("a", "Смена", { group: "income" })])), { 1: "id:a name", 2: "id:a alias", 3: "id:a alias" });
});

test("имя из одних знаков или одного вида сравнивается как есть", () => {
  assert.deepEqual(plain(proposeContractors([item(1, "ИП"), item(2, "ИП"), item(3, "???")], [])), { 1: "new:1 new", 2: "new:1 name", 3: "new:3 new" });
  assert.deepEqual(plain(proposeCategories([item(1, "???", { group: "income" }), item(2, "—", { group: "income" })], [])), { 1: "new:1 new", 2: "new:2 new" });
});

test("статья: только своего вида, пояснение в скобках — часть имени", () => {
  const p = plain(proposeCategories([
    item(1, "Аренда", { group: "expense" }), item(2, "Аренда", { group: "income" }), item(3, "Кредит (Банк А)", { group: "expense" }), item(4, "Кредит (Банк Б)", { group: "expense" }),
    item(5, "Прочий доход", { group: "income" }), item(6, "Менеджер", { group: "expense" }), item(7, "менеджер", { group: "expense" }),
  ], [our("a", "Аренда", { group: "expense" }), our("b", "Прочие доходы", { group: "income" })]));
  assert.deepEqual(p, { 1: "id:a name", 2: "new:2 new", 3: "new:3 new", 4: "new:4 new", 5: "id:b similar", 6: "new:6 new", 7: "new:6 name" });
});

test("статья: выплаты двух должностей идут в одну статью Adesk", () => {
  const ours = [our("a", "Мастер", { group: "expense", adesk_id: 1 }), our("b", "Старший мастер", { group: "expense", adesk_id: 1 }), our("c", "Бармен", { group: "expense", adesk_id: 2 }), our("d", "Старший бармен", { group: "expense", adesk_id: 2 })];
  assert.deepEqual(plain(proposeCategories([item(1, "Кальянщик", { group: "expense" }), item(2, "Бармен", { group: "expense" })], ours)), { 1: "id:a payout", 2: "id:c name" });
});

test("статья с хвостом «- Банк» идёт туда же, куда основная", () => {
  const items = [item(1, "Смена", { group: "income" }), item(2, "Смена - Банк", { group: "income", operations: 99 }), item(3, "Смена - Банк", { group: "expense" }), item(4, "Обед - чай", { group: "income" })];
  assert.deepEqual(plain(proposeCategories(items, [])), { 1: "new:1 new", 2: "new:1 alias", 3: "new:3 new", 4: "new:4 new" });
  assert.equal(proposeCategories(items, [our("a", "Смена", { group: "income" })]).get(2)!.choice, "id:a");
  // Основная уже связана и названа у нас иначе.
  assert.equal(proposeCategories([items[1]], [our("a", "Выручка", { group: "income", linked: [{ name: "Смена", inn: null }] })]).get(2)!.choice, "id:a");
  assert.deepEqual(proposeCategories([item(1, "Смена", { group: "income" })], [our("a", "Смена", { group: "income" }), our("b", "смена", { group: "income" })]).get(1), { choice: null, reason: "many" });
});

test("счёт: только свободный и в той же валюте", () => {
  const p = proposeAccounts([item(1, "Депозит", { group: "RUB" }), item(2, "Депозит", { group: "USD" }), item(3, "Сейф", { group: "RUB" })], [our("a", "Депозит", { group: "RUB" }), our("b", "Сейф", { group: "RUB", adesk_id: 9 })]);
  assert.deepEqual(plain(p), { 1: "id:a name", 2: "new:2 new", 3: "new:3 new" });
  // Два одноимённых к одному нашему: связь навсегда, выбирает человек.
  assert.deepEqual(plain(proposeAccounts([item(1, "Сейф", { group: "RUB" }), item(2, "Сейф", { group: "RUB" })], [our("a", "Сейф", { group: "RUB" })])), { 1: "null many", 2: "null many" });
});

test("вид контрагента и счёта", () => {
  assert.deepEqual([legalForm('ООО "Дом"', null), legalForm("Дом", "Индивидуальный предприниматель Котов"), legalForm("ПАО Дом", null), legalForm("АО Дом", null), legalForm("Аорта", null), legalForm("Ипподром", null)], ["OOO", "IP", "PAO", "AO", "OTHER", "OTHER"]);
  assert.deepEqual([accountType({ type: 1 }), accountType({ type: 2, number: "40700000000000000000" }), accountType({ type: 2, number: "" }), accountType({ type: 4 })], ["cash", "checking", "fund", "fund"]);
});

test("одинаковый выбор — одна группа, спорное видно", () => {
  assert.deepEqual(groupChoices([{ adesk_id: 1, choice: "new:1" }, { adesk_id: 2, choice: "none" }, { adesk_id: 3, choice: "new:1" }]), [{ adesk_ids: [1, 3], choice: "new:1" }, { adesk_ids: [2], choice: "none" }]);
  assert.deepEqual((["inn", "name", "payout", "alias", "similar", "new"] as const).filter(needsLook), ["payout", "alias", "similar"]);
  assert.deepEqual([needsLook("loose"), needsLook("many"), needsLook("unread"), needsLook("stale")], [true, true, true, true]);
});
