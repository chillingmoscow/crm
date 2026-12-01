import { test } from "node:test";
import assert from "node:assert/strict";

import { hotkeyGroupsForPath } from "./hotkeys.ts";

const descriptions = (path: string, station?: boolean) =>
  hotkeyGroupsForPath(path, station).flatMap((g) => g.entries.map((e) => e.description));

test("«Резервы» вне станции: 1–3 переключают вид, ввода ПИНа нет", () => {
  const list = descriptions("/crm/hall");
  assert.ok(list.includes("Столы") && list.includes("Список") && list.includes("Таймлайн"));
  assert.ok(!list.some((d) => d.includes("ПИН")));
});

test("«Резервы» на станции: цифры — ПИН, 1–3 вида нет, остальные клавиши на месте", () => {
  const list = descriptions("/crm/hall", true);
  assert.ok(!list.includes("Столы") && !list.includes("Список") && !list.includes("Таймлайн"));
  assert.ok(list.includes("Отметить приход: набрать свой ПИН"));
  assert.ok(list.includes("Новый резерв") && list.includes("Сегодня"));
});

test("ввод ПИНа на станции виден в любом разделе станции", () => {
  assert.ok(descriptions("/station", true).includes("Отметить приход: набрать свой ПИН"));
  assert.ok(!descriptions("/dashboard").includes("Отметить приход: набрать свой ПИН"));
});
