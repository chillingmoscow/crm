import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStockActCards } from "./card.ts";
import {
  activeTemplate,
  actStatusView,
  emptyForm,
  formHasInput,
  lineQuantity,
  maxLines,
  PROCESSING_NOT_CONFIGURED_TEXT,
  quantityText,
  readFormDraft,
  setupBlocker,
  submitBlocker,
  TEMPLATE_GONE_TEXT,
  toSaveLines,
} from "./form.ts";
import { categoryFilter, filterProducts } from "./product-search.ts";
import { categoryOf, formatSmall, isActInProgress, parseProcessingTemplates, processingResults, ruleFor, smallUnit } from "./processing.ts";

const KEY = "11111111-1111-4111-8111-111111111111";
const T1 = "22222222-2222-4222-8222-222222222222";
const T2 = "33333333-3333-4333-8333-333333333333";
const template = {
  id: T1, name: "Табак: Сейф → Зал", fromTitle: "Сейф", toTitle: "Зал",
  results: [{ category: "Стандарт", name: "Табак / Стандарт" }, { category: "Премиум", name: "Табак / Премиум" }],
};
const setup = { reasons: [], storeConfigured: false, fromPhone: true, canPost: false, templates: [template], timezone: "Europe/Moscow" };
const product = (name: string, unitName = "кг") => ({ id: KEY, name, kind: "ingredient", unitName, groupName: null, photoUrl: null, photoFullUrl: null });
const line = (name: string, quantity: string, unit = "кг") => ({ key: name, product: product(name, unit), quantity });
const nb = (s: string) => s.replace(/\u00a0/g, " ");

test("категория — начало названия до « / », регистр не важен", () => {
  assert.equal(categoryOf("Стандарт / Sebero / Vanilla"), "Стандарт");
  assert.equal(categoryOf("Чаша"), "Чаша");
  assert.equal(ruleFor(template.results, "СТАНДАРТ / Deus")?.name, "Табак / Стандарт");
  assert.equal(ruleFor(template.results, "Стандартный / Deus"), undefined);
});

test("вводят граммы, хранятся килограммы — без хвостов плавающей точки", () => {
  assert.equal(lineQuantity("processing", line("Стандарт / A", "200")), 0.2);
  assert.equal(lineQuantity("processing", line("Стандарт / A", "7 635")), 7.635);
  assert.equal(lineQuantity("processing", line("Стандарт / A", "0,2")), null, "0,2 г — скорее всего опечатка: ждём граммы");
  assert.equal(lineQuantity("processing", line("Стандарт / A", "0")), null);
  assert.equal(lineQuantity("processing", line("Стандарт / A", "")), null);
  assert.equal(lineQuantity("processing", line("Стандарт / A", "3", "шт")), 3);
  assert.equal(lineQuantity("writeoff", line("Стандарт / A", "0,2")), 0.2);
  assert.equal(quantityText(0.125, "processing", "кг"), "125");
  assert.equal(quantityText(0.35), "0,35");
  assert.deepEqual(smallUnit("л."), { label: "мл", factor: 1000 });
  assert.equal(nb(formatSmall(7.6350000000000025, "кг")), "7 635 г");
  assert.equal(formatSmall(2, "шт"), "2 шт");
  assert.equal(formatSmall(null, "кг"), "—");
});

test("итог складывается по категориям в порядке шаблона", () => {
  const r = processingResults(template, [
    { name: "Премиум / X", quantity: 0.08, unitName: "кг" },
    { name: "Стандарт / A", quantity: 0.1, unitName: "кг" },
    { name: "стандарт / B", quantity: 0.2, unitName: "кг" },
    { name: "Чаша / C", quantity: 5, unitName: "шт" },
  ]);
  assert.deepEqual(r.map((x) => [x.name, x.quantity]), [["Табак / Стандарт", 0.3], ["Табак / Премиум", 0.08]]);
});

test("форма: чего не хватает, шаблон по умолчанию, строки для сохранения", () => {
  const empty = emptyForm(KEY, "processing");
  assert.equal(submitBlocker(empty, setup), "Добавьте позицию");
  const one = { ...empty, lines: [line("Стандарт / A", "")] };
  assert.equal(submitBlocker(one, setup), "Укажите количество");
  assert.equal(submitBlocker({ ...empty, lines: [line("Чаша / A", "100")] }, setup), "Не подходит к шаблону «Табак: Сейф → Зал»");
  const ready = { ...empty, lines: [line("Стандарт / A", "200")] };
  assert.equal(submitBlocker(ready, setup), null, "с телефона фото и комментарий не нужны");
  assert.deepEqual(toSaveLines(ready), [{ productId: KEY, quantity: 0.2 }]);
  assert.equal(activeTemplate({ ...ready, templateId: T2 }, setup.templates)?.id, T1, "шаблон убрали — берём первый");
  const edit = { ...ready, actId: KEY, revision: 2, templateId: T2 };
  assert.equal(activeTemplate(edit, setup.templates), null, "правка: молча менять склады нельзя");
  assert.equal(submitBlocker(edit, setup), TEMPLATE_GONE_TEXT);
  assert.equal(submitBlocker({ ...ready, lines: [line("Стандарт / A", "12,5")] }, setup), "Укажите граммы целым числом");
  assert.equal(activeTemplate(emptyForm(KEY), setup.templates), null);
  assert.equal(setupBlocker(setup, "processing"), null, "склад по умолчанию и причины переработке не нужны");
  assert.equal(setupBlocker({ ...setup, templates: [] }, "processing"), PROCESSING_NOT_CONFIGURED_TEXT);
  assert.equal(formHasInput(empty), false);
  assert.equal(maxLines("processing"), 100);
});

test("черновик помнит шаблон, чужой виду — нет", () => {
  const draft = { ...emptyForm(KEY, "processing"), templateId: T1, lines: [line("Стандарт / A", "200")] };
  assert.equal(readFormDraft(JSON.parse(JSON.stringify(draft)))?.templateId, T1);
  assert.equal(readFormDraft({ ...draft, kind: "writeoff" })?.templateId, null);
});

test("шаблоны из базы: испорченные пропускаются", () => {
  const good = { id: T1, name: "А", fromStore: 16, toStore: 2, rules: [{ category: "Стандарт", productId: KEY }, { category: 5 }] };
  assert.deepEqual(parseProcessingTemplates([good, null, { id: T2 }, "x"]), [{ ...good, rules: [good.rules[0]] }]);
  assert.deepEqual(parseProcessingTemplates(null), []);
});

test("поиск по загруженным позициям: слова в любом порядке, сначала то, что есть", () => {
  const rows = [
    { name: "Стандарт / Сёрбет / Ваниль", stock: 0 },
    { name: "Стандарт / Deus / Ваниль", stock: 0.2 },
    { name: "Премиум / Bonche / Барбарис", stock: null },
  ];
  assert.deepEqual(filterProducts(rows, "ваниль стандарт").map((r) => r.stock), [0.2, 0]);
  assert.equal(filterProducts(rows, "сербет").length, 1);
  assert.equal(filterProducts(rows, "  ").length, 0);
  assert.equal(categoryFilter(["Стандарт", 'A"b%']), 'name.ilike."Стандарт%",name.ilike."A\\"b\\\\%%"');
});

test("статус: пока акт проводится сам — «Проводится», после сбоя или отмены — обычный", () => {
  const card = (over = {}) => ({ autoPost: true, status: "saved", lastError: null, ...over });
  assert.equal(isActInProgress(card()), true);
  assert.equal(isActInProgress(card({ status: "pending" })), true);
  assert.equal(isActInProgress(card({ status: "send_failed" })), false);
  assert.equal(isActInProgress(card({ status: "posting", lastError: "сбой" })), false);
  assert.equal(isActInProgress(card({ autoPost: false, status: "pending" })), false);
  assert.deepEqual(actStatusView("saved", true), { label: "Проводится", tone: "info", editable: false, resend: false });
  assert.equal(actStatusView("pending")?.label, "Ждёт проведения");
});

test("карточка: ушедшее — позиции, результат — отдельно, склады названиями", () => {
  const act = {
    id: "a", kind: "processing", status: "pending", revision: 1, created_by: null, occurred_at: "2026-12-21T10:00:00Z", created_at: "2026-12-21T10:00:00Z",
    from_phone: false, comment: null, payer_pool: null, payer_key: null, last_error: null, auto_post_by: "u", template_id: T1, template_name: template.name,
  };
  const row = (id: string, position: number, name: string, quantity: string, role: string, store: number) => ({
    id, act_id: "a", position, product_id: id, product_name: name, unit_name: "кг", quantity, reason_external_id: null, role, store_external_id: store,
  });
  const [card] = buildStockActCards({
    acts: [act], photos: [], docs: [], authors: new Map(), reasons: new Map(), fileUrls: new Map(), catalogPhotos: new Map(), hint: null,
    stores: new Map([[16, "Сейф"], [2, "Зал"]]),
    lines: [row("r", 3, "Табак / Стандарт", "0.3", "in", 2), row("1", 1, "Стандарт / A", "0.1", "out", 16), row("2", 2, "Стандарт / B", "0.2", "out", 16)],
  });
  assert.deepEqual(card.lines.map((l) => l.name), ["Стандарт / A", "Стандарт / B"]);
  assert.equal(card.autoPost, true);
  assert.deepEqual([card.processing?.fromStore, card.processing?.toStore, card.processing?.results[0].quantity], ["Сейф", "Зал", 0.3]);
});
