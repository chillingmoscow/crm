import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { categoriesToLikePatterns } from "./action-categories.ts";
import { auditModuleOf } from "./modules.ts";
import { STOCK_ACT_AUDIT_CODES, stockActPhrase } from "./stock-acts-text.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const SQL = ["526_stock_acts_rpc.sql", "533_stock_acts_processing.sql", "537_stock_act_rights_and_journal.sql", "539_stock_supplies.sql", "541_supply_payment_marks.sql"]
  .map((name) => readFileSync(join(root, "supabase/migrations", name), "utf8"))
  .join("\n");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

test("у каждого кода stock.acts.* и stock.supplies.* из миграций 526, 533, 537, 539, 541 и кода приложения есть фраза, и наоборот", () => {
  const used = new Set<string>(SQL.match(/'stock\.(acts|supplies)\.[a-z_]+'/g)?.map((s) => s.slice(1, -1)));
  for (const file of sourceFiles(join(root, "src/lib/stock/acts"))) {
    if (file.endsWith(".test.mts")) continue;
    for (const m of readFileSync(file, "utf8").matchAll(/"(stock\.(?:acts|supplies)\.[a-z_]+)"/g)) used.add(m[1]);
  }
  for (const code of used) assert.ok(STOCK_ACT_AUDIT_CODES.includes(code), `нет фразы для ${code}`);
  for (const code of STOCK_ACT_AUDIT_CODES) assert.ok(used.has(code), `фраза для кода, которого никто не пишет: ${code}`);
});

test("коды относятся к разделу «Номенклатура и склад»", () => {
  for (const code of STOCK_ACT_AUDIT_CODES) assert.equal(auditModuleOf(code), "stock", code);
});

test("каждый код попадает под какую-нибудь категорию фильтра «Действие»", () => {
  const patterns = [
    "created", "changed", "deleted",
  ].flatMap((c) => categoriesToLikePatterns([c]));
  for (const code of STOCK_ACT_AUDIT_CODES)
    assert.ok(patterns.some((p) => code.endsWith(p.slice(1))), `${code} не попадает ни в одну категорию`);
});

test("фразы", () => {
  assert.equal(stockActPhrase("stock.acts.created", { kind: "writeoff", lines: 3 }).text, "оформил(а) акт списания");
  assert.deepEqual(stockActPhrase("stock.acts.created", { kind: "writeoff", lines: 3 }).lines, ["Позиций: 3"]);
  assert.deepEqual(stockActPhrase("stock.acts.rejected", { kind: "writeoff", reason: "не та позиция" }).lines, [
    "Причина: не та позиция",
  ]);
  assert.equal(
    stockActPhrase("stock.acts.payer_set", { kind: "writeoff", before: "Вся команда", after: "Один сотрудник: Анна" }).text,
    "разнес(ла) акт списания: Один сотрудник: Анна",
  );
  assert.equal(stockActPhrase("stock.acts.payer_set", { kind: "writeoff", before: "Вся команда" }).text, "снял(а) разнесение акта списания");
  assert.equal(stockActPhrase("stock.acts.posted", { kind: "writeoff", source: "quickresto" }).text, "заметил(а), что акт списания проведён в Quick Resto");
  assert.equal(stockActPhrase("stock.acts.unposted", { kind: "writeoff" }).text, "отменил(а) проведение акта списания");
  assert.deepEqual(
    stockActPhrase("stock.acts.settings_saved", {
      before: { defaultStore: 1, categoryRules: [], reasons: [{ externalId: 5, hidden: false, photoRequired: false }] },
      after: { defaultStore: 2, categoryRules: [], reasons: [{ externalId: 5, hidden: false, photoRequired: true }] },
    }).lines,
    ["Склад по умолчанию изменён", "Причины списания: изменено 1 причина"],
  );
  assert.deepEqual(
    stockActPhrase("stock.acts.settings_saved", {
      before: { processingTemplates: [] },
      after: { processingTemplates: [{ name: "Табак: Сейф → Зал" }] },
    }),
    { text: "изменил(а) шаблоны переработки", lines: ["Шаблоны: Табак: Сейф → Зал"] },
  );
  assert.equal(stockActPhrase("stock.acts.posted", { kind: "processing" }).text, "провёл(а) акт переработки");
  assert.equal(stockActPhrase("stock.acts.created", {}).text, "оформил(а) акт списания");
});

test("содержимое акта: номер, дата, причина, позиции в граммах, длинный список сокращён", () => {
  const items = [{ name: "Лимон", quantity: 0.2, unit: "кг" }, { name: "Бокал", quantity: 2, unit: "шт" }];
  const d = { kind: "writeoff", number: "АС3310", occurredAt: "2026-12-23 18:05", reasonTitle: "Порча", comment: "Упал", items };
  assert.deepEqual(stockActPhrase("stock.acts.created", d), {
    text: "оформил(а) акт списания №\u00a0АС3310",
    lines: ["Дата акта: 23.12.2026, 18:05", "Причина: Порча", "Комментарий: Упал", "Лимон — 200 г", "Бокал — 2 шт"],
  });
  assert.deepEqual(stockActPhrase("stock.acts.rejected", { ...d, reason: "не та позиция" }).lines, [
    "Причина: не та позиция", "Лимон — 200 г", "Бокал — 2 шт",
  ]);
  const many = Array.from({ length: 10 }, (_, i) => ({ name: `Табак ${i}`, quantity: 1, unit: "шт" }));
  const { lines } = stockActPhrase("stock.acts.created", { kind: "processing", items: many });
  assert.equal(lines.length, 9);
  assert.equal(lines.at(-1), "И ещё 2 позиции");
});

test("правка: видно, что было и что стало", () => {
  const before = {
    occurredAt: "2026-12-23 18:05", reasonTitle: "Порча",
    items: [{ name: "Лимон", quantity: 0.2, unit: "кг" }, { name: "Мята", quantity: 1, unit: "шт" }],
  };
  const after = {
    kind: "writeoff", occurredAt: "2026-12-23 18:05", reasonTitle: "Бой", comment: "Уточнил", photos: 1,
    items: [{ name: "Лимон", quantity: 0.3, unit: "кг" }, { name: "Бокал", quantity: 2, unit: "шт" }],
  };
  assert.deepEqual(stockActPhrase("stock.acts.updated", { ...after, before }).lines, [
    "Причина: Порча → Бой", "Комментарий: — → Уточнил", "Фото: 0 → 1",
    "Лимон: 200 г → 300 г", "Добавлено: Бокал — 2 шт", "Убрано: Мята — 1 шт",
  ]);
  assert.deepEqual(stockActPhrase("stock.acts.updated", { ...before, before }).lines, ["Содержимое не изменилось"]);
});

test("сбой проведения и его отмены", () => {
  assert.deepEqual(stockActPhrase("stock.acts.post_failed", { kind: "cooking", stage: "posting", error: "Нет связи" }), {
    text: "не смог(ла) провести акт приготовления", lines: ["Ответ: Нет связи"],
  });
  assert.equal(stockActPhrase("stock.acts.post_failed", { kind: "writeoff", stage: "posted" }).text, "не смог(ла) отменить проведение акта списания");
});

test("накладная: поставщик, номер с бумаги, суммы и НДС", () => {
  const d = {
    kind: "supply",
    supplier: "Ромашка",
    supplierNumber: "УТ-15",
    number: "ПН-7",
    store: "Бар",
    occurredAt: "2026-12-23 18:05",
    amountCents: 123450,
    items: [
      { name: "Лимон", quantity: 2.5, unit: "кг", amountCents: 100000, vatRate: 10 },
      { name: "Мята", quantity: 0.5, unit: "кг", amountCents: 23450, vatRate: 0 },
    ],
  };
  const nb = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");
  const created = stockActPhrase("stock.acts.created", d);
  assert.equal(nb(created.text), "внёс(ла) приходную накладную № УТ-15");
  assert.deepEqual(created.lines.map(nb), [
    "Поставщик: Ромашка",
    "Сумма: 1 234,50 ₽",
    "Склад: Бар",
    "Дата накладной: 23.12.2026, 18:05",
    "Лимон — 2,5 кг, 1 000,00 ₽, НДС 10 %",
    "Мята — 0,5 кг, 234,50 ₽, без НДС",
  ]);
  const before = { ...d, supplier: "Василёк", supplierNumber: undefined, store: "Кухня", amountCents: 110000,
    items: [{ ...d.items[0], amountCents: 110000 }] };
  assert.deepEqual(stockActPhrase("stock.acts.updated", { ...d, before }).lines.map(nb), [
    "Поставщик: Василёк → Ромашка",
    "Номер: без номера → УТ-15",
    "Сумма: 1 100,00 ₽ → 1 234,50 ₽",
    "Склад: Кухня → Бар",
    "Лимон: 2,5 кг, 1 100,00 ₽, НДС 10 % → 2,5 кг, 1 000,00 ₽, НДС 10 %",
    "Добавлено: Мята — 0,5 кг, 234,50 ₽, без НДС",
  ]);
  assert.equal(
    nb(stockActPhrase("stock.acts.posted", { ...d, source: "quickresto" }).text),
    "заметил(а), что приходную накладную № УТ-15 провели в Quick Resto",
  );
});

test("оплата накладной: кто отметил или что заметили в Quick Resto", () => {
  const nb = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");
  const d = { number: "УТ-15", supplier: "Ромашка", amountCents: 123450, paidDate: "2026-12-23", account: "Касса" };
  const paid = stockActPhrase("stock.supplies.paid", d);
  assert.equal(nb(paid.text), "отметил(а) накладную № УТ-15 оплаченной");
  assert.deepEqual(paid.lines.map(nb), ["Поставщик: Ромашка", "Сумма: 1 234,50 ₽", "Дата оплаты: 23.12.2026", "Счёт: Касса"]);
  assert.equal(nb(stockActPhrase("stock.supplies.unpaid", d).text), "снял(а) отметку об оплате накладной № УТ-15");
  assert.equal(
    nb(stockActPhrase("stock.supplies.unpaid", { ...d, source: "quickresto" }).text),
    "заметил(а), что отметку об оплате накладной № УТ-15 сняли в Quick Resto",
  );
});
