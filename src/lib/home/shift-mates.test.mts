import assert from "node:assert/strict";
import test from "node:test";
import { shiftMatesText, type ShiftMate } from "./shift-mates.ts";

const mate = (id: string, firstName: string, sameRole = false, lastName: string | null = null): ShiftMate => ({
  id,
  firstName,
  lastName,
  sameRole,
});

test("никого — строки нет", () => {
  assert.equal(shiftMatesText([]), null);
});

test("один, двое и порядок: сначала своя должность", () => {
  assert.equal(shiftMatesText([mate("1", "Анна")]), "С вами Анна");
  assert.equal(shiftMatesText([mate("1", "Анна"), mate("2", "Мария", true)]), "С вами Мария и Анна");
});

test("пятеро названы все, шестеро — четверо и ещё 2", () => {
  const names = ["Анна", "Борис", "Вера", "Глеб", "Дарья", "Егор"].map((n, i) => mate(String(i), n));
  assert.equal(shiftMatesText(names.slice(0, 5)), "С вами Анна, Борис, Вера, Глеб и Дарья");
  assert.equal(shiftMatesText(names), "С вами Анна, Борис, Вера, Глеб и ещё 2");
});

test("две смены одного человека — одно имя, тёзки — с буквой фамилии", () => {
  assert.equal(shiftMatesText([mate("1", "Анна"), mate("1", "Анна")]), "С вами Анна");
  assert.equal(
    shiftMatesText([mate("1", "Анна", false, "Котова"), mate("2", "Анна", false, "Ильина")]),
    "С вами Анна К. и Анна И.",
  );
});
