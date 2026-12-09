import { test } from "node:test";
import assert from "node:assert/strict";
import { allHistoryEvents, authorizedClients, backOrderIds, historyEvents, readPendingHistories, transferOrigin, transferredFrom } from "./order-history.ts";

const ds = (...objects: unknown[]) => ({ ds: objects.map((object) => ({ object })) });
const moved = "Открыт заказ 7 (QDR786) после переноса с 6 (ENQ382) гостей:\nГость 1 (был Гость 1):";

test("номер на терминале → id заказа бэк-офиса", () => {
  const ids = backOrderIds(ds({ identifierForClient: "QDR786", id: 5 }, { identifierForClient: "", id: 6 }));
  assert.deepEqual([...ids!], [["QDR786", 5]]);
  assert.equal(backOrderIds({}), null);
});

test("перенос: старый номер из события openTableOrderByTransfer", () => {
  const events = historyEvents(ds({ historyType: "openTableOrderByTransfer", summary: moved }))!;
  assert.equal(transferredFrom(events, "QDR786"), "ENQ382");
});

test("название стола со скобками и буквами не мешает", () => {
  const events = historyEvents(
    ds({ historyType: "openTableOrderByTransfer", summary: "Открыт заказ Bar (DFZ348) после переноса с VIP (2) (HHI382) гостей:" }),
  )!;
  assert.equal(transferredFrom(events, "DFZ348"), "HHI382");
});

test("не перенос, чужой номер или непонятный текст — null", () => {
  assert.equal(transferredFrom(historyEvents(ds({ historyType: "other", summary: moved }))!, "QDR786"), null);
  assert.equal(transferredFrom(historyEvents(ds({ historyType: "openTableOrderByTransfer", summary: moved }))!, "AAA111"), null);
  assert.equal(transferredFrom(historyEvents(ds({ historyType: "openTableOrderByTransfer", summary: "Открыт заказ" }))!, "QDR786"), null);
  assert.equal(historyEvents({ error: 1 }), null);
});

test("перенос с непонятным текстом всё равно перенос", () => {
  assert.equal(transferOrigin(historyEvents(ds({ historyType: "openTableOrderByTransfer", summary: "Открыт заказ" }))!, "QDR786"), "?");
  assert.equal(transferOrigin(historyEvents(ds({ historyType: "openTableOrderByTransfer", summary: moved }))!, "QDR786"), "ENQ382");
  assert.equal(transferOrigin(historyEvents(ds({ historyType: "openTableOrder", summary: "" }))!, "QDR786"), null);
});

const auth = (label: string, guests: number[], time = 0) => ({
  historyType: "authorizeGuests",
  summary: `Авторизованы гости ${label}:\n${guests.map((n) => `  • Гость ${n}`).join("\n")}`,
  time,
});
const clients = (...events: unknown[]) => authorizedClients(historyEvents(ds(...events))!);

test("кого авторизовали: имя с группой, по порядку авторизации", () => {
  assert.deepEqual(
    clients(auth("Петрова Анна  (Steel 2%)", [1], 10), { historyType: "addProduct", summary: "Гость 1 - Добавлено блюдо", time: 20 }, auth("Сидоров Пётр (Heritage (20%) 7%)", [2], 30)),
    ["Петрова Анна  (Steel 2%)", "Сидоров Пётр (Heritage (20%) 7%)"],
  );
});

test("гостя заказа авторизовали заново — прежний клиент уходит", () => {
  assert.deepEqual(clients(auth("Б Б (Gold 5%)", [1], 30), auth("А А (Gold 5%)", [1], 10), auth("В В (Gold 5%)", [2], 20)), ["В В (Gold 5%)", "Б Б (Gold 5%)"]);
});

test("одна карта на нескольких гостей заказа — один клиент", () => {
  assert.deepEqual(clients(auth("А А (Gold 5%)", [1, 2], 10), auth("А А (Gold 5%)", [3], 20)), ["А А (Gold 5%)"]);
  // Одного из двух переавторизовали — первый остаётся за вторым гостем.
  assert.deepEqual(clients(auth("А А (Gold 5%)", [1, 2], 10), auth("Б Б (Gold 5%)", [2], 20)), ["А А (Gold 5%)", "Б Б (Gold 5%)"]);
});

test("строка без списка гостей тоже считается; чужие события и непонятный текст — нет", () => {
  assert.deepEqual(clients({ historyType: "authorizeGuests", summary: "Авторизованы гости А А (Gold 5%):" }), ["А А (Gold 5%)"]);
  assert.deepEqual(clients({ historyType: "authorizeGuests", summary: "Что-то другое" }, { historyType: "other", summary: "Авторизованы гости А (Gold):" }), []);
});

test("длинная история читается страницами; непонятный ответ — вся не прочитана", async () => {
  const page = (n: number) => ds(...Array.from({ length: n }, () => ({ historyType: "addProduct", summary: "" })));
  const starts: number[] = [];
  const events = await allHistoryEvents(async (start) => (starts.push(start), page(start < 300 ? 150 : 7)));
  assert.deepEqual(starts, [0, 150, 300]);
  assert.equal(events!.length, 307);
  assert.equal(await allHistoryEvents(async (start) => (start ? {} : page(150))), null);
  // Касса не слушает «начиная с» — не читаем бесконечно.
  let calls = 0;
  await allHistoryEvents(async () => (calls++, page(150)));
  assert.equal(calls, 5);
});

test("время строкой тоже задаёт порядок авторизаций", () => {
  const at = (label: string, time: string) => ({ ...auth(label, [1]), time });
  assert.deepEqual(clients(at("Б Б (Gold 5%)", "2026-12-08T20:00:00Z"), at("А А (Gold 5%)", "2026-12-08T19:00:00Z")), ["Б Б (Gold 5%)"]);
});

test("касса отдаёт страницы короче запрошенных — читаем дальше; короткую историю — один раз", async () => {
  const page = (n: number) => ds(...Array.from({ length: n }, () => ({ historyType: "addProduct", summary: "" })));
  const starts: number[] = [];
  const capped = await allHistoryEvents(async (start) => (starts.push(start), page(start < 200 ? 100 : 7)));
  assert.deepEqual(starts, [0, 100, 200]);
  assert.equal(capped!.length, 207);
  let calls = 0;
  await allHistoryEvents(async () => (calls++, page(12)));
  assert.equal(calls, 1);
});

const pending = [{ venueId: "v", number: "QDR786" }, { venueId: "v", number: "NOPE" }];
function run(source: { orders: () => Promise<unknown>; history: (id: number) => Promise<unknown> }) {
  const recorded: [string, boolean][] = [];
  const done = readPendingHistories({
    pending,
    limit: 5,
    open: () => source,
    record: async (p, events) => { recorded.push([p.number, events !== null]); },
    isRateLimit: (e) => e === "429",
    warn: () => {},
  });
  return done.then((outcome) => ({ outcome, recorded }));
}

test("бэк-офис не пустил или не отдал список — попытки номерам не засчитываются", async () => {
  assert.deepEqual(await run({ orders: () => Promise.reject(new Error("вход")), history: async () => ds() }), { outcome: "unavailable", recorded: [] });
  assert.deepEqual(await run({ orders: async () => ({ error: "x" }), history: async () => ds() }), { outcome: "unavailable", recorded: [] });
});

test("список прочитан: история номера или неудача записываются; 429 попыткой не считается", async () => {
  const orders = async () => ds({ identifierForClient: "QDR786", id: 5 });
  assert.deepEqual(await run({ orders, history: async () => ds() }), { outcome: "done", recorded: [["QDR786", true], ["NOPE", false]] });
  assert.deepEqual(await run({ orders, history: () => Promise.reject("429") }), { outcome: "limited", recorded: [] });
});
