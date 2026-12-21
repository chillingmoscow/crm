import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { categoriesToLikePatterns } from "./action-categories.ts";
import { auditModuleOf } from "./modules.ts";
import { STOCK_ACT_AUDIT_CODES, stockActPhrase } from "./stock-acts-text.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const SQL = ["526_stock_acts_rpc.sql", "533_stock_acts_processing.sql"]
  .map((name) => readFileSync(join(root, "supabase/migrations", name), "utf8"))
  .join("\n");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

test("у каждого кода stock.acts.* из миграций 526, 533 и кода приложения есть фраза, и наоборот", () => {
  const used = new Set<string>(SQL.match(/'stock\.acts\.[a-z_]+'/g)?.map((s) => s.slice(1, -1)));
  for (const file of sourceFiles(join(root, "src/lib/stock/acts"))) {
    if (file.endsWith(".test.mts")) continue;
    for (const m of readFileSync(file, "utf8").matchAll(/"(stock\.acts\.[a-z_]+)"/g)) used.add(m[1]);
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
