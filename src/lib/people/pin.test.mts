import assert from "node:assert/strict";
import test from "node:test";

import { checkInStaffPins, freePins, isStationPin, peopleWithoutPin, pickFreePin, restoredPinWarning } from "./pin.ts";

// Все ПИНы, которые выдаёт подбор: 1000–9999.
const allPins = () => {
  const pins = new Set<string>();
  for (let i = 1000; i < 10000; i++) pins.add(String(i));
  return pins;
};

test("pickFreePin: всегда 4 цифры без ведущего нуля и не занятый", () => {
  const taken = new Set(["1000", "1234", "5555", "9999"]);
  for (const r of [0, 0.0001, 0.1234, 0.5, 0.9999, 0.999999999]) {
    const pin = pickFreePin(taken, () => r);
    assert.match(pin, /^[1-9]\d{3}$/);
    assert.ok(!taken.has(pin));
  }
  assert.equal(pickFreePin(taken, () => 0), "1001");
  assert.equal(pickFreePin(taken, () => 0.999999999), "9998");
});

test("freePins: 9 000 вариантов, ни одного с ведущим нулём", () => {
  const free = freePins(new Set());
  assert.equal(free.length, 9000);
  assert.ok(free.every((pin) => /^[1-9]\d{3}$/.test(pin)));
});

test("pickFreePin: остался один свободный — его и отдаёт", () => {
  const taken = allPins();
  taken.delete("4821");
  for (const r of [0, 0.5, 0.999]) assert.equal(pickFreePin(taken, () => r), "4821");
});

test("pickFreePin: ПИНы с ведущим нулём не выдаются, даже если свободны", () => {
  // Свободны только 0000–0999 — выдавать нечего.
  assert.throws(() => pickFreePin(allPins(), () => 0), /Свободных ПИНов не осталось/);
});

test("pickFreePin: все 9 000 заняты — ошибка", () => {
  const taken = allPins();
  assert.equal(taken.size, 9000);
  assert.throws(() => pickFreePin(taken, Math.random), /Свободных ПИНов не осталось/);
});

test("pickFreePin: занятые не из 4 цифр не мешают", () => {
  const taken = new Set(["12345", "", "abcd"]);
  assert.match(pickFreePin(taken, Math.random), /^[1-9]\d{3}$/);
});

test("isStationPin: только ровно 4 цифры", () => {
  assert.equal(isStationPin("0123"), true);
  assert.equal(isStationPin("123"), false);
  assert.equal(isStationPin("12345"), false);
  assert.equal(isStationPin(" 1234"), false);
  assert.equal(isStationPin(null), false);
  assert.equal(isStationPin(undefined), false);
});

test("peopleWithoutPin: сотрудники и подменные без ПИНа из 4 цифр", () => {
  const employees = [
    { id: "e1", name: "Анна", casual: false, local_user_id: "u1", quickresto_pin: null },
    { id: "e2", name: "Борис", casual: false, local_user_id: "u2", quickresto_pin: null },
    { id: "e3", name: "Вера", casual: false, local_user_id: "u3", quickresto_pin: "7777" },
    // Не работает в заведении (уволен) — не считается.
    { id: "e4", name: "Глеб", casual: false, local_user_id: "u4", quickresto_pin: null },
    { id: "e5", name: "Дина", casual: true, local_user_id: null, quickresto_pin: null },
    { id: "e6", name: "Ефим", casual: true, local_user_id: null, quickresto_pin: "4321" },
    // Не отмечается (не участвует в учёте) — не считается.
    { id: "e7", name: "Жанна", casual: false, local_user_id: "u7", quickresto_pin: null },
    { id: "e8", name: "Зоя", casual: true, local_user_id: null, quickresto_pin: "12" },
    // Штатный без учётной записи — карточки нет, ПИН выдать негде.
    { id: "e9", name: "Иван", casual: false, local_user_id: null, quickresto_pin: null },
  ];
  const staffPins = new Map<string, string | null>([
    ["u1", "1234"],
    ["u2", null],
    ["u3", "123"],
    ["u7", null],
  ]);
  const names = peopleWithoutPin({ employees, staffPins, marks: (id) => id !== "e7" });
  assert.deepEqual(names, ["Борис", "Вера", "Дина", "Зоя"]);
});

test("возврат уволенного: сброшенный базой занятый ПИН — предупреждение, остальное — без него", () => {
  assert.match(restoredPinWarning("5104", null) ?? "", /без ПИНа/);
  assert.equal(restoredPinWarning("5104", "5104"), null);
  assert.equal(restoredPinWarning(null, null), null);
  assert.equal(restoredPinWarning("", null), null);
});

test("checkInStaffPins: должность, которая не выходит на смены, ПИН не требует — если смен у человека нет", () => {
  const staff = [
    { user_id: "u1", terminal_pin: null, role_id: "barman" },
    { user_id: "u2", terminal_pin: null, role_id: "accountant" },
    { user_id: "u3", terminal_pin: "1234", role_id: null },
  ];
  const pins = checkInStaffPins(staff, new Set(["accountant"]), new Set());
  assert.deepEqual([...pins.keys()], ["u1", "u3"]);
  const names = peopleWithoutPin({
    employees: [
      { id: "e1", name: "Бармен", casual: false, local_user_id: "u1", quickresto_pin: null },
      { id: "e2", name: "Бухгалтер", casual: false, local_user_id: "u2", quickresto_pin: null },
      { id: "e3", name: "Без должности", casual: false, local_user_id: "u3", quickresto_pin: null },
    ],
    staffPins: pins,
    marks: () => true,
  });
  assert.deepEqual(names, ["Бармен"]);
  assert.equal(checkInStaffPins(staff, new Set(), new Set()).size, 3);
  // Скрытой должности всё равно ставят смены — ПИН нужен.
  assert.deepEqual([...checkInStaffPins(staff, new Set(["accountant"]), new Set(["u2"])).keys()], ["u1", "u2", "u3"]);
});
