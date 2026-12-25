import assert from "node:assert/strict";
import test from "node:test";

import {
  attendanceTitle,
  bankStatementsText,
  candidatesTitle,
  financeInboxDetail,
  financeInboxTitle,
  inventoryActsTitle,
  inventoryReviewDetail,
  namesPreview,
  nextDaysText,
  payoutName,
  payrollCommentsDetail,
  payrollCommentsTitle,
  peopleDative,
  stationPinsTitle,
  stockActsOldestDetail,
  stockActsTitle,
  telegramChatsTitle,
  unassignedWriteoffsDetail,
  unassignedWriteoffsTitle,
  unassignedShiftsTitle,
  overdueDetail,
  unassignedShiftsDetail,
  urgentFirst,
} from "./attention-text.ts";
import type { InboxParts } from "../../types/finance.ts";

const nb = (s: string) => s.replace(/ /g, " ");

const inbox = (parts: Partial<InboxParts>): InboxParts => ({
  payments: 0, overdue: 0, official: 0, payouts: 0, urgentPayouts: 0, ...parts,
});

test("«На разбор»: срочное названо по частям", () => {
  const detail = (parts: Partial<InboxParts>) => nb(financeInboxDetail(inbox(parts)));
  assert.equal(detail({ payments: 5, overdue: 2 }), "Из них 2 просрочены");
  assert.equal(detail({ payments: 2, overdue: 2 }), "Все просрочены");
  // Платёж просрочен, а карточка KPI нет: «все просрочены» было бы неправдой.
  assert.equal(detail({ payments: 1, overdue: 1, payouts: 1 }), "Из них 1 просрочен");
  assert.equal(detail({ official: 1 }), "1 официальная выплата не проведена");
  assert.equal(
    detail({ payments: 3, overdue: 1, official: 2, payouts: 4, urgentPayouts: 1 }),
    "1 платёж просрочен, 2 официальные выплаты не проведены, 1 выплата зарплаты не завершена",
  );
  assert.equal(detail({ payments: 3 }), "Ожидаемые платежи, по которым нужно решение");
  assert.equal(detail({ payouts: 2 }), "Выплаты зарплаты, по которым нужно решение");
  assert.equal(detail({ payments: 1, payouts: 2 }), "Платежи и выплаты зарплаты, по которым нужно решение");
});

test("склонения пунктов очереди", () => {
  assert.equal(nb(financeInboxTitle(inbox({ payments: 1 }))), "1 платёж ждёт разбора");
  assert.equal(nb(financeInboxTitle(inbox({ payments: 2, official: 1 }))), "3 платежа ждут разбора");
  assert.equal(nb(financeInboxTitle(inbox({ payouts: 1 }))), "1 дело ждёт разбора");
  assert.equal(nb(financeInboxTitle(inbox({ payments: 2, payouts: 3 }))), "5 дел ждут разбора");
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
    soon: ["Эрик"],
  };
  assert.equal(medicalBooksTitle(s), "4 сотрудника без медкнижки, 1 просроченная медкнижка");
  assert.equal(
    medicalBooksDetail(s),
    "Гамлет, Дмитрий, Кристина и ещё 2. У 1 истекает в ближайшие 30 дней",
  );
});

test("медкнижки: только истекающие", async () => {
  const m = await import("./attention-text.ts");
  // Между числом и словом — неразрывный пробел.
  const sp = (t: string | null) => t?.replace(/\u00a0/g, " ") ?? null;
  const medicalBooksTitle = (x: Parameters<typeof m.medicalBooksTitle>[0]) => sp(m.medicalBooksTitle(x));
  const medicalBooksDetail = (x: Parameters<typeof m.medicalBooksDetail>[0]) => sp(m.medicalBooksDetail(x));
  const soonOnly = { missing: [], expired: [], soon: ["Эрик", "Наталия"] };
  assert.equal(medicalBooksTitle(soonOnly), "2 медкнижки истекают в ближайшие 30 дней");
  assert.equal(medicalBooksDetail(soonOnly), "Эрик, Наталия");
});

test("ПИН для рабочей станции: число и имена", () => {
  assert.equal(stationPinsTitle(1), "Нет ПИНа для рабочей станции: 1");
  assert.equal(stationPinsTitle(7), "Нет ПИНа для рабочей станции: 7");
  assert.equal(namesPreview([]), null);
  assert.equal(namesPreview(["Анна", "Борис"]), "Анна, Борис");
  assert.equal(namesPreview(["Анна", "Борис", "Вера", "Глеб", "Дина"]), "Анна, Борис, Вера и ещё 2");
});

test("акты Sheerly: сколько не проведено и самый старый", () => {
  assert.equal(stockActsTitle(1, "writeoff"), "Не проведено списаний: 1");
  assert.equal(stockActsTitle(5, "cooking"), "Не проведено приготовлений: 5");
  assert.equal(stockActsTitle(2, "processing"), "Не проведено переработок: 2");
  assert.equal(nb(stockActsTitle(1200, "writeoff")), "Не проведено списаний: 1 200");
  const now = new Date("2026-12-20T09:00:00Z"); // 12:00 по Москве
  // Вчера 23:10 по Москве = 20:10 UTC.
  assert.equal(stockActsOldestDetail("2026-12-19T20:10:00Z", now, "Europe/Moscow"), "Самый старый: вчера, 23:10");
  assert.equal(stockActsOldestDetail("2026-12-20T06:05:00Z", now, "Europe/Moscow"), "Самый старый: сегодня, 09:05");
  // Дальше вчера — дата: день по поясу заведения (21:30 UTC 16-го — уже 17-е в Москве).
  assert.equal(stockActsOldestDetail("2026-12-16T21:30:00Z", now, "Europe/Moscow"), "Самый старый: 17 декабря, 00:30");
  assert.equal(stockActsOldestDetail("2026-12-20T06:05:00Z", now, "Europe/Moscow", "supply"), "Самая старая: сегодня, 09:05");
  assert.equal(stockActsOldestDetail(null, now, "Europe/Moscow"), null);
  assert.equal(stockActsOldestDetail("не дата", now, "Europe/Moscow"), null);
});

test("списания без плательщика: сколько всего и по месяцам", () => {
  assert.equal(unassignedWriteoffsTitle(104), "Не выбрано, кто платит за списания: 104");
  assert.equal(
    unassignedWriteoffsDetail([
      { month: "2026-11", count: 67 },
      { month: "2026-12", count: 37 },
    ]),
    "67 за ноябрь, 37 за декабрь. Без этого удержание не посчитать",
  );
});

test("банки: одна беда — своим текстом, несколько — числом и перечнем", () => {
  assert.deepEqual(bankStatementsText(["Сбер: истёк сертификат"]), { title: "Сбер: истёк сертификат", detail: null });
  const two = bankStatementsText(["Сбер: истёк сертификат", "Т‑Банк: нет доступа"]);
  assert.equal(two.title.replaceAll("\u00a0", " "), "Банковские выписки: 2 подключения требуют внимания");
  assert.equal(two.detail, "Сбер: истёк сертификат; Т‑Банк: нет доступа");
});

test("очередь: срочное первым, порядок источников внутри сохраняется", () => {
  const item = (title: string, urgent: boolean) =>
    ({ kind: "candidates", count: 1, urgent, title, detail: null, href: "/", action: "Открыть" }) as const;
  const items = [item("а", false), item("б", true), item("в", false), item("г", true)];
  assert.deepEqual(urgentFirst(items).map((i) => i.title), ["б", "г", "а", "в"]);
});

test("сколько просрочено и сколько смен без сотрудника сегодня", () => {
  assert.equal(overdueDetail(0, 5), null);
  assert.equal(overdueDetail(1, 5), "Из них 1 просрочен");
  assert.equal(overdueDetail(2, 5), "Из них 2 просрочены");
  assert.equal(overdueDetail(3, 3), "Все просрочены");
  assert.equal(overdueDetail(1, 1), "Срок уже прошёл");
  assert.equal(unassignedShiftsDetail(0, 4, 3), nextDaysText(3));
  assert.equal(unassignedShiftsDetail(1, 4, 3), "Из них сегодня 1");
  assert.equal(unassignedShiftsDetail(2, 2, 3), "Сегодня");
});

test("расхождения в чатах: сколько сотрудников и кто", () => {
  assert.equal(nb(telegramChatsTitle(1)), "Расхождения в чатах: 1 сотрудник");
  assert.equal(nb(telegramChatsTitle(3)), "Расхождения в чатах: 3 сотрудника");
  assert.equal(nb(telegramChatsTitle(11)), "Расхождения в чатах: 11 сотрудников");
});

test("комментарии к записям зарплаты: один — с текстом, несколько — числом и именами", () => {
  const c = (name: string, kind = "deduction", body = "Я пришёл вовремя") => ({ name, kind, body });
  const title = (...x: ReturnType<typeof c>[]) => payrollCommentsTitle(x).replace(/\u00a0/g, " ");
  assert.equal(title(c("Иван")), "Комментарий к штрафу ждёт ответа");
  assert.equal(title(c("Иван", "warning")), "Комментарий к предупреждению ждёт ответа");
  assert.equal(title(c("Иван", "inventory")), "Комментарий к начислению или удержанию ждёт ответа");
  assert.equal(title(c("Иван"), c("Анна"), c("Пётр")), "3 комментария к штрафам ждут ответа");
  assert.equal(title(c("Иван"), c("Анна", "bonus")), "2 комментария к начислениям и удержаниям ждут ответа");
  assert.equal(payrollCommentsDetail([c("Иван", "deduction", "Я пришёл\nвовремя ")]), "Иван: «Я пришёл вовремя»");
  assert.equal(payrollCommentsDetail([c("Иван"), c("Анна"), c("Иван")]), "Иван, Анна");
});

test("длинный комментарий на главной обрезан по слову", () => {
  const detail = payrollCommentsDetail([{ name: "Иван", kind: "deduction", body: "терминал не работал ".repeat(30) }]) ?? "";
  assert.ok(detail.length < 160);
  assert.match(detail, /(терминал|не|работал)…»$/);
});
