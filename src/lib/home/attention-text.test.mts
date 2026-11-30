import assert from "node:assert/strict";
import test from "node:test";

import {
  attendanceTitle,
  candidatesTitle,
  financeInboxTitle,
  inventoryActsTitle,
  inventoryReviewDetail,
  namesPreview,
  nextDaysText,
  payoutName,
  peopleDative,
  stationPinsTitle,
  unassignedShiftsTitle,
} from "./attention-text.ts";

const nb = (s: string) => s.replace(/ /g, " ");

test("склонения пунктов очереди", () => {
  assert.equal(nb(financeInboxTitle(1)), "1 платёж ждёт разбора");
  assert.equal(nb(financeInboxTitle(3)), "3 платежа ждут разбора");
  assert.equal(nb(candidatesTitle(1)), "1 новая анкета кандидатов");
  assert.equal(nb(candidatesTitle(2)), "2 новые анкеты кандидатов");
  assert.equal(nb(candidatesTitle(5)), "5 новых анкет кандидатов");
  assert.equal(nb(unassignedShiftsTitle(4)), "4 смены без сотрудника");
  assert.equal(nb(attendanceTitle(1)), "1 выход ждёт проверки");
  assert.equal(nb(attendanceTitle(11)), "11 выходов ждут проверки");
  assert.equal(nb(inventoryActsTitle(1)), "1 акт инвентаризации не проведён");
  assert.equal(nb(inventoryActsTitle(6)), "6 актов инвентаризации не проведены");
  assert.equal(nb(nextDaysText(3)), "На ближайшие 3 дня");
});

test("inventoryReviewDetail", () => {
  assert.equal(inventoryReviewDetail(0, 3), null);
  assert.equal(inventoryReviewDetail(1, 1), "Акт ждёт проверки");
  assert.equal(inventoryReviewDetail(2, 2), "Все ждут проверки");
  assert.equal(inventoryReviewDetail(2, 6), "Из них 2 ждут проверки");
});

test("выплата и получатели", () => {
  assert.equal(payoutName("2026-11-01", 2), "вторая выплата за ноябрь");
  assert.equal(payoutName("2026-12-01", 1), "первая выплата за декабрь");
  assert.equal(peopleDative(1), "1 сотруднику");
  assert.equal(peopleDative(11), "11 сотрудникам");
  assert.equal(peopleDative(21), "21 сотруднику");
});

test("медкнижки: без медкнижки и просроченные — в заголовке, имена — в подробностях", async () => {
  const m = await import("./attention-text.ts");
  // Между числом и словом — неразрывный пробел.
  const sp = (t: string | null) => t?.replace(/\u00a0/g, " ") ?? null;
  const medicalBooksTitle = (x: Parameters<typeof m.medicalBooksTitle>[0]) => sp(m.medicalBooksTitle(x));
  const medicalBooksDetail = (x: Parameters<typeof m.medicalBooksDetail>[0]) => sp(m.medicalBooksDetail(x));
  const s = {
    missing: ["Гамлет", "Дмитрий", "Кристина", "Никита"],
    expired: ["Сергей"],
    unknown: ["Кристине"],
    soon: [],
  };
  assert.equal(medicalBooksTitle(s), "4 сотрудника без медкнижки · 1 просроченная медкнижка");
  assert.equal(
    medicalBooksDetail(s),
    "Гамлет, Дмитрий, Кристина и ещё 2 · у 1 не отмечено, есть ли медкнижка",
  );
});

test("медкнижки: только истекающие и непроверенные", async () => {
  const m = await import("./attention-text.ts");
  // Между числом и словом — неразрывный пробел.
  const sp = (t: string | null) => t?.replace(/\u00a0/g, " ") ?? null;
  const medicalBooksTitle = (x: Parameters<typeof m.medicalBooksTitle>[0]) => sp(m.medicalBooksTitle(x));
  const medicalBooksDetail = (x: Parameters<typeof m.medicalBooksDetail>[0]) => sp(m.medicalBooksDetail(x));
  assert.equal(
    medicalBooksTitle({ missing: [], expired: [], unknown: [], soon: ["Эрик", "Наталия"] }),
    "2 медкнижки истекают в ближайшие 30 дней",
  );
  const unknownOnly = { missing: [], expired: [], unknown: ["Кристине"], soon: [] };
  assert.equal(medicalBooksTitle(unknownOnly), "1 медкнижка не проверена");
  assert.equal(medicalBooksDetail(unknownOnly), "Кристине");
});

test("ПИН для рабочей станции: число и имена", () => {
  assert.equal(stationPinsTitle(1), "Нет ПИНа для рабочей станции: 1");
  assert.equal(stationPinsTitle(7), "Нет ПИНа для рабочей станции: 7");
  assert.equal(namesPreview([]), null);
  assert.equal(namesPreview(["Анна", "Борис"]), "Анна, Борис");
  assert.equal(namesPreview(["Анна", "Борис", "Вера", "Глеб", "Дина"]), "Анна, Борис, Вера и ещё 2");
});
