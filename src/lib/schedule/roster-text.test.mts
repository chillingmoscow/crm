import assert from "node:assert/strict";
import test from "node:test";
import { readRosterReply } from "./roster-text.ts";

const day = (d: number, p: string[], m: number | null = 1, w: string | null = null) => ({ d, m, w, p });
const reply = (days: unknown[], unread: string[] = []) => JSON.stringify({ days, unread });

export const BAR = `@ChillingAssistent
График работы барменов на 2027 год

1 Тимур
2 Тимур
3 Тимур
4 Валентин Петрович
5 Валентин Петрович
6 Валентин Петрович
7 Валентин Петрович, Тимур
8 Валентин Петрович, Тимур
9 Тимур
10 Артур`;

const HOOKAH = `Расписание с 01.01-03.01 включительно
Пт 01.01 Михаил
Сб 02.01 Глеб

Расписание с 04.01-10.01 включительно
Пт 08.01 Глеб Михаил
Сб 09.01 Глеб Максим В`;

test("бармены: месяца нет, отчество не второй человек, порядок сохранён", () => {
  const r = readRosterReply(
    reply([
      ...[1, 2, 3].map((d) => day(d, ["Тимур"], null)),
      ...[4, 5, 6].map((d) => day(d, ["Валентин Петрович"], null)),
      ...[7, 8].map((d) => day(d, ["Валентин Петрович", "Тимур"], null)),
      day(9, ["Тимур"], null),
      day(10, ["Артур"], null),
    ]),
    BAR,
  );
  assert.equal(r.days.length, 10);
  assert.deepEqual(r.days[6], { day: 7, month: null, weekday: null, people: ["Валентин Петрович", "Тимур"], notes: [] });
  assert.ok(r.days.every((d) => d.notes.length === 0));
  assert.deepEqual(r.unread, []);
});

test("мастера: день недели читается, заголовок периода не считается строкой дня", () => {
  const r = readRosterReply(
    reply([
      day(1, ["Михаил"], 1, "пт"),
      day(2, ["Глеб"], 1, "сб"),
      day(8, ["Глеб", "Михаил"], 1, "пт"),
      day(9, ["Глеб", "Максим В"], 1, "Сб"),
    ]),
    HOOKAH,
  );
  assert.deepEqual(r.days.map((d) => d.weekday), [5, 6, 5, 6]);
  assert.ok(r.days.every((d) => d.notes.length === 0));
  assert.deepEqual(r.unread, []);
});

test("имени нет в тексте — отбрасывается с пометкой", () => {
  const r = readRosterReply(reply([day(1, ["Тимур", "Виктор"], null)]), "1 Тимур");
  assert.deepEqual(r.days[0].people, ["Тимур"]);
  assert.match(r.days[0].notes[0], /Виктор/);
});

test("имя из другой строки остаётся, но с пометкой", () => {
  const r = readRosterReply(reply([day(1, ["Артур"]), day(2, ["Артур"])]), "1.01 Тимур\n2.01 Артур");
  assert.match(r.days[0].notes.join(" "), /Проверьте/);
  assert.deepEqual(r.days[1].notes, []);
});

test("второе имя в строке потеряно — пометка", () => {
  const r = readRosterReply(reply([day(8, ["Глеб"])]), "Пт 08.01 Глеб Михаил");
  assert.match(r.days[0].notes[0], /Михаил/);
});

test("строка с датой не прочитана — попадает в непрочитанные", () => {
  const r = readRosterReply(reply([day(1, ["Анна"])]), "1.01 Анна\n2.01 Олег");
  assert.deepEqual(r.unread, ["2.01 Олег"]);
});

test("диапазон, запись по людям и падеж не дают ложных пометок", () => {
  const range = readRosterReply(reply([4, 5, 6].map((d) => day(d, ["Артур"], null))), "4-6 Артур");
  assert.ok(range.days.every((d) => d.notes.length === 0));
  assert.deepEqual(range.unread, []);
  const people = readRosterReply(reply([day(1, ["Тимур"], 2), day(8, ["Артур", "Тимур"], 2)]), "Февраль\nТимур - 1\nАртур: 8 (с Тимуром вечером)");
  assert.ok(people.days.every((d) => d.notes.length === 0));
});

test("месяц словом и время в строке — не имена", () => {
  const r = readRosterReply(reply([day(5, ["Анна"]), day(6, [])]), "5 января Анна 14:00\n6 января Выходной");
  assert.deepEqual(r.days.map((d) => d.notes), [[], []]);
  assert.deepEqual(r.days[1].people, []);
});

test("ответ в обёртке ``` читается, негодные дни пропускаются", () => {
  const r = readRosterReply("```json\n" + reply([day(1, ["Анна"]), day(40, ["Анна"]), { d: "x" }]) + "\n```", "1.01 Анна");
  assert.equal(r.days.length, 1);
});

test("мусор или пустой ответ — ошибка по-русски", () => {
  for (const bad of ["", "не json", "[]", reply([])])
    assert.throws(() => readRosterReply(bad, "1 Анна"), /Не удалось прочитать график/);
});
