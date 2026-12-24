import assert from "node:assert/strict";
import { test } from "node:test";

import { myTodos } from "./my-todo-text.ts";

const full = { avatar_url: "a.jpg", birth_date: "2000-01-01", phone: "+79990000000", telegram_id: "1" };
const none = { avatar_url: null, birth_date: null, phone: " ", telegram_id: null };
const run = (medical: { required: boolean; present: boolean; validUntil: string | null }) =>
  myTodos(full, medical, "2026-12-10", "2027-01-09");

test("пустой профиль — четыре пункта со ссылкой в профиль", () => {
  const list = myTodos(none, { required: false, present: false, validUntil: null }, "2026-12-10", "2027-01-09");
  assert.deepEqual(list.map((t) => t.key), ["avatar", "birth_date", "phone", "telegram_id"]);
  assert.ok(list.every((t) => t.href === "/profile"));
});

test("медкнижка: нет — пункт первым и без ссылки", () => {
  const [first] = myTodos(none, { required: true, present: false, validUntil: null }, "2026-12-10", "2027-01-09");
  assert.equal(first.title, "Предоставьте медкнижку");
  assert.equal(first.href, null);
});

test("медкнижка: просрочена и скоро истекает", () => {
  assert.equal(run({ required: true, present: true, validUntil: "2026-12-09" })[0].title, "Медкнижка просрочена");
  assert.equal(run({ required: true, present: true, validUntil: "2026-12-10" })[0].title, "Медкнижка действует до 10 декабря");
});

test("всё заполнено или медкнижка не нужна — пунктов нет", () => {
  assert.deepEqual(run({ required: true, present: true, validUntil: "2027-06-01" }), []);
  assert.deepEqual(run({ required: true, present: true, validUntil: null }), []);
  assert.deepEqual(run({ required: false, present: false, validUntil: null }), []);
});

test("вход через Telegram настроен — пункт зовёт подключить, а не вписать число", () => {
  const list = (telegramLogin: boolean) =>
    myTodos({ ...full, telegram_id: null }, { required: false, present: false, validUntil: null }, "2026-12-10", "2027-01-09", telegramLogin);
  const [todo] = list(true);
  assert.equal(todo.title, "Укажите Telegram ID");
  assert.equal(todo.detail, "Подключите Telegram — вас пригласят в чаты");
  assert.equal(todo.href, "/profile");
  assert.equal(list(false)[0].detail, "Чтобы вас пригласили в рабочие чаты");
});

test("не вступил в чаты — пункт со счётчиком и ссылкой; все вступили — пункта нет", () => {
  const list = (chatsToJoin: number) =>
    myTodos(full, { required: false, present: false, validUntil: null }, "2026-12-10", "2027-01-09", false, chatsToJoin);
  assert.deepEqual(list(3), [{ key: "chats", title: "Вступите в чаты", detail: "Осталось 3", href: "/profile/chats", tone: "warning" }]);
  assert.deepEqual(list(0), []);
});
