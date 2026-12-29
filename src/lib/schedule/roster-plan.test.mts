import assert from "node:assert/strict";
import test from "node:test";
import {
  autoCells,
  cellState,
  dateRoster,
  familiarPeople,
  guessGroup,
  matchPerson,
  missingDays,
  templateGroups,
  type RosterPerson,
} from "./roster-plan.ts";

const row = (day: number, month: number | null = null, people = ["Анна"], weekday: number | null = null) => ({
  day, month, weekday, people, notes: [] as string[],
});
const dates = (rows: ReturnType<typeof row>[], today: string, shift = 0) =>
  dateRoster(rows, today, shift).map((r) => r.date);

test("месяца нет: в конце декабря «1, 2» — это январь", () => {
  assert.deepEqual(dates([row(1), row(2)], "2026-12-29"), ["2027-01-01", "2027-01-02"]);
});
test("месяца нет: начало месяца только прошло — текущий месяц, давно — следующий", () => {
  assert.deepEqual(dates([row(1), row(15)], "2027-01-03"), ["2027-01-01", "2027-01-15"]);
  assert.deepEqual(dates([row(1)], "2027-01-20"), ["2027-02-01"]);
});
test("список через границу месяцев", () => {
  assert.deepEqual(dates([row(30), row(31), row(1), row(2)], "2026-12-29"), ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
});
test("месяц указан — год ближайший к сегодня", () => {
  assert.deepEqual(dates([row(31, 12), row(1, 1)], "2026-12-29"), ["2026-12-31", "2027-01-01"]);
  assert.deepEqual(dates([row(31, 12)], "2027-01-02"), ["2026-12-31"]);
});
test("месяц сменили: сдвигаются все дни, несуществующий остаётся без даты", () => {
  const rows = dateRoster([row(30, 1), row(31, 1)], "2026-12-29", 5);
  assert.deepEqual(rows.map((r) => r.date), ["2027-06-30", null]);
  assert.match(rows[1].notes[0], /31 июня/);
});
test("день недели сверяется с датой", () => {
  const [ok, bad] = dateRoster([row(1, 1, ["Анна"], 5), row(2, 1, ["Анна"], 5)], "2026-12-29");
  assert.deepEqual(ok.notes, []);
  assert.match(bad.notes[0], /пт.*сб/i);
});
test("один день двумя строками — одна строка, люди по порядку", () => {
  const r = dateRoster([row(1, 1, ["Анна"]), row(1, 1, ["Олег", "Анна"])], "2026-12-29");
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].people, ["Анна", "Олег"]);
});

const p = (id: string, first: string, last = "", former = false): RosterPerson => ({ id, first, last, former });
const TEAM = [
  p("nat", "Татьяна", "К"), p("alex", "Валентин", "П"), p("nikA", "Максим", "А"), p("nikV", "Максим", "В"),
  p("dm", "Михаил", "Соколов"), p("rus", "Тимур", "И"), p("cas", "Пётр", "Лесной"), p("old", "Артур", "Старый", true),
];
const none = new Set<string>();
const id = (name: string, familiar = none, team = TEAM) => matchPerson(name, team, familiar);

test("имена: точное, ё/е, отчество, фамилия и буква", () => {
  assert.deepEqual(id("Тимур"), { id: "rus", sure: true, options: ["rus"] });
  assert.deepEqual(id("Валентин Петрович"), { id: "alex", sure: true, options: ["alex"] });
  assert.equal(id("Максим В").id, "nikV");
  assert.equal(id("Максим В.").id, "nikV");
  assert.equal(id("Соколов Михаил").id, "dm");
  assert.equal(id("Соколов").id, "dm");
  assert.equal(id("Петр").id, "cas");
});
test("похожее и короткое имя — подставляем, но просим проверить", () => {
  assert.deepEqual(id("Таня"), { id: "nat", sure: false, options: ["nat"] });
  assert.deepEqual(id("Миша"), { id: "dm", sure: false, options: ["dm"] });
});
test("двое с одним именем: решает работа по этим шаблонам, иначе выбирает человек", () => {
  assert.deepEqual(id("Максим"), { id: null, sure: false, options: ["nikA", "nikV"] });
  assert.deepEqual(id("Максим", new Set(["nikV"])), { id: "nikV", sure: false, options: ["nikA", "nikV"] });
});
test("чужая фамилия и незнакомое имя не подставляются", () => {
  assert.equal(id("Михаил Волков").id, null);
  assert.deepEqual(id("Виктор"), { id: null, sure: false, options: [] });
  assert.equal(id("Валентина").id, null);
});
test("бывший подменный — только если больше никого", () => {
  assert.equal(id("Артур").id, "old");
  assert.equal(id("Артур", none, [...TEAM, p("new", "Артур", "Новый")]).id, "new");
});

const t = (tid: string, name: string, subtitle: string, start: string, variants: { days: number[]; start_time: string; end_time: string }[] = [], archived = false) => ({
  id: tid, name, subtitle, start_time: start, end_time: "02:00", variants, archived,
});
const TEMPLATES = [
  t("bv", "Бармен", "вечер", "18:00"), t("bd", "Бармен", "день", "12:00"),
  t("mv", "Мастер", "вечер", "17:00", [{ days: [5, 6, 7], start_time: "17:00", end_time: "02:00" }]), t("md", "Мастер", "день", "13:00"),
  t("m", "Менеджер", "", "12:00"), t("x", "Старый", "", "10:00", [], true),
];
const groups = templateGroups(TEMPLATES);
const group = (key: string) => groups.find((g) => g.name === key)!;

test("группы: по названию, внутри по времени, без архива", () => {
  assert.deepEqual(groups.map((g) => [g.name, g.templates.map((x) => x.id)]), [
    ["Бармен", ["bd", "bv"]], ["Мастер", ["md", "mv"]], ["Менеджер", ["m"]],
  ]);
});
test("чей график: слово в тексте, иначе прошлые смены людей", () => {
  const shifts = [{ template_id: "md", person: "dm" }, { template_id: "mv", person: "dm" }, { template_id: "bd", person: "rus" }];
  assert.equal(guessGroup(groups, "График работы барменов", ["dm"], shifts), group("Бармен").key);
  assert.equal(guessGroup(groups, "Расписание с 01.01", ["dm", "rus"], shifts), group("Мастер").key);
  assert.equal(guessGroup(groups, "Расписание", ["zzz"], shifts), null);
  assert.deepEqual([...familiarPeople(group("Мастер"), shifts)], ["dm"]);
});

test("первый — в ранний шаблон, второй — в следующий, третьему места нет", () => {
  assert.deepEqual(autoCells("2027-01-08", ["a", "b", "c"], group("Мастер")), { cells: { md: "a", mv: "b" }, extra: [2] });
  assert.deepEqual(autoCells("2027-01-08", ["a"], group("Мастер")), { cells: { md: "a", mv: null }, extra: [] });
});
test("шаблон в этот день не работает — в него не ставим", () => {
  assert.deepEqual(autoCells("2027-01-07", ["a", "b"], group("Мастер")), { cells: { md: "a" }, extra: [1] });
});
test("неизвестный человек держит своё место", () => {
  assert.deepEqual(autoCells("2027-01-08", [null, "b"], group("Мастер")).cells, { md: null, mv: "b" });
});

test("состояние места: создать, уже стоит, занято, человек занят, дважды", () => {
  const shifts = [
    { date: "2027-01-08", template_id: "md", person: "a" },
    { date: "2027-01-08", template_id: null, person: "z" },
    { date: "2027-01-09", template_id: "md", person: null },
  ];
  const state = (date: string, templateId: string, cells: Record<string, string | null>) =>
    cellState({ date, templateId, cells, shifts });
  assert.deepEqual(state("2027-01-10", "md", { md: "a" }), { kind: "create" });
  assert.deepEqual(state("2027-01-08", "md", { md: "a" }), { kind: "same" });
  assert.deepEqual(state("2027-01-08", "md", { md: "b" }), { kind: "taken", by: "a" });
  assert.deepEqual(state("2027-01-09", "md", { md: "b" }), { kind: "taken", by: null });
  assert.deepEqual(state("2027-01-08", "mv", { md: null, mv: "z" }), { kind: "busy" });
  assert.deepEqual(state("2027-01-10", "mv", { md: "a", mv: "a" }), { kind: "twice" });
  assert.deepEqual(state("2027-01-10", "mv", { md: "a", mv: null }), { kind: "empty" });
});

test("пропуски: внутри списка и хвост месяца у длинного графика", () => {
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => `2027-01-${String(from + i).padStart(2, "0")}`);
  assert.deepEqual(missingDays(range(1, 30)), ["2027-01-31"]);
  assert.deepEqual(missingDays(range(1, 10)), []);
  assert.deepEqual(missingDays(["2027-01-01", "2027-01-03"]), ["2027-01-02"]);
  assert.deepEqual(missingDays([]), []);
});
