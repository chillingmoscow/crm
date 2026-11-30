import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { categoriesToLikePatterns } from "./action-categories.ts";
import { auditModuleOf } from "./modules.ts";
import { CHECK_IN_AUDIT_CODE, checkInPhrase } from "./payroll-attendance-text.ts";

const like = (pattern: string, code: string) =>
  new RegExp(
    `^${pattern
      .split("")
      .map((ch) => (ch === "*" ? ".*" : ch === "_" ? "." : ch.replace(/[.+?^${}()|[\]\\]/g, "\\$&")))
      .join("")}$`,
  ).test(code);
const inCat = (cat: string, code: string) => categoriesToLikePatterns([cat]).some((p) => like(p, code));

const SQL_467 = readFileSync(new URL("../../../supabase/migrations/467_station_checkin_marks.sql", import.meta.url), "utf8");
const FORMAT = readFileSync(new URL("./format.tsx", import.meta.url), "utf8");

test("отметка прихода из 467: код и ключи details — те, что читает фраза", () => {
  assert.ok(SQL_467.includes(`'${CHECK_IN_AUDIT_CODE}'`));
  const details = /'payroll\.attendance\.checked_in'[\s\S]*?jsonb_build_object\(([^;]*?)\)\s*\n/.exec(SQL_467)?.[1] ?? "";
  const keys = [...details.matchAll(/'([a-zA-Z]+)',/g)].map((m) => m[1]);
  assert.deepEqual(keys, ["markId", "shiftId", "stationId", "name"]);
  // Значение ПИНа в журнал не пишется.
  assert.doesNotMatch(details, /pin/i);
  assert.ok(FORMAT.includes(`"${CHECK_IN_AUDIT_CODE}"`), "нет фразы в format.tsx");
});

test("отметка прихода: раздел «Зарплата», категория «Создание»", () => {
  assert.equal(auditModuleOf(CHECK_IN_AUDIT_CODE), "payroll");
  assert.ok(inCat("created", CHECK_IN_AUDIT_CODE));
  assert.ok(!inCat("changed", CHECK_IN_AUDIT_CODE));
  assert.ok(!inCat("deleted", CHECK_IN_AUDIT_CODE));
});

test("фраза отметки: сам сотрудник, подменный без учётной записи, отметка без смены", () => {
  const withShift = { markId: "m", shiftId: "s", stationId: "w", name: "Иван Петров" };
  assert.deepEqual(checkInPhrase(withShift, true), { text: "отметил(а) приход на рабочей станции", lines: [] });
  assert.deepEqual(checkInPhrase(withShift, false), {
    text: "записал(а) приход на рабочей станции · Иван Петров",
    lines: [],
  });
  assert.deepEqual(checkInPhrase({ ...withShift, shiftId: null }, true).lines, [
    "Без смены в графике — ждёт решения в «Сверке отметок»",
  ]);
  assert.equal(checkInPhrase({}, false).text, "записал(а) приход на рабочей станции · Сотрудник");
});
