import test from "node:test";
import assert from "node:assert/strict";
import { buildInviteMessage } from "./chat-invites-message.ts";

test("one button per chat with the chat title", () => {
  const m = buildInviteMessage("Иван Петров", "Бармен", [
    { title: "Бары", url: "https://t.me/+a" }, { title: "Общий", url: "https://t.me/+b" },
  ]);
  assert.match(m.text, /Приглашения для Иван Петров \(Бармен\)/);
  assert.match(m.text, /2–3 чата в минуту/);
  assert.deepEqual(m.buttons, [[{ text: "Бары", url: "https://t.me/+a" }], [{ text: "Общий", url: "https://t.me/+b" }]]);
});
test("no chats: short message without buttons", () => {
  const m = buildInviteMessage("Иван Петров", "Бармен", []);
  assert.equal(m.text, "Для должности Бармен нет чатов с приглашениями (Иван Петров)");
  assert.equal(m.buttons, undefined);
});
test("missing role name", () => {
  assert.match(buildInviteMessage("А Б", null, []).text, /без должности/);
});
test("failed chats are listed under the message, links stay as buttons", () => {
  const m = buildInviteMessage("А Б", "Бармен", [{ title: "Общий", url: "https://t.me/+b" }], ["Бары", "Кухня"]);
  assert.match(m.text, /\nНе удалось создать приглашение: Бары, Кухня$/);
  assert.equal(m.buttons?.length, 1);
});

test("the no-unban hint is added only when there are links and the bans were not lifted", () => {
  const link = [{ title: "Общий", url: "https://t.me/+b" }];
  assert.doesNotMatch(buildInviteMessage("А Б", "Бармен", link).text, /Telegram ID в карточке/);
  assert.match(buildInviteMessage("А Б", "Бармен", link, [], { unbanned: false }).text, /Telegram ID в карточке не указан/);
  assert.doesNotMatch(buildInviteMessage("А Б", "Бармен", [], [], { unbanned: false }).text, /Telegram ID в карточке/);
});

test("уже состоит везде: коротко и без кнопок", () => {
  const all = buildInviteMessage("А Б", "Бармен", [], [], { already: ["Бары", "Общий"] });
  assert.equal(all.text, "А Б (Бармен) уже состоит в этих чатах, приглашения не нужны: Бары, Общий.");
  assert.equal(all.buttons, undefined);
  assert.equal(
    buildInviteMessage("А Б", "Бармен", [], [], { already: ["Бары"] }).text,
    "А Б (Бармен) уже состоит в чате «Бары», приглашение не нужно.",
  );
});

test("состоит в части чатов: остальные кнопками, эти — строкой", () => {
  const m = buildInviteMessage("А Б", "Бармен", [{ title: "Общий", url: "https://t.me/+b" }], [], { already: ["Бары"] });
  assert.match(m.text, /\nУже состоит: Бары$/);
  assert.equal(m.buttons?.length, 1);
  const removed = buildInviteMessage("А Б", "Бармен", [], [], { already: ["Бары"], skipped: ["Кухня"] });
  assert.match(removed.text, /Уже состоит: Бары\nНе приглашён.*Кухня/);
  assert.doesNotMatch(removed.text, /Перешлите/);
});

test("ссылок нет — пересылать не просим", () => {
  const m = buildInviteMessage("А Б", "Бармен", [], ["Кухня"], { already: ["Бары"], unbanned: false });
  assert.equal(m.text, "Приглашения для А Б (Бармен).\nНе удалось создать приглашение: Кухня\nУже состоит: Бары");
  assert.equal(m.buttons, undefined);
});

test("чат закрыт для приглашений — так и сказано", () => {
  const m = buildInviteMessage("А Б", "Бармен", [], [], { closed: ["Бары"] });
  assert.equal(m.text, "Приглашения для А Б (Бармен).\nНе приглашён — чат в архиве или приглашения в него выключены: Бары");
});
