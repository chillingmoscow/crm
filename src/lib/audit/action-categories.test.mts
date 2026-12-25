import { test } from "node:test";
import assert from "node:assert/strict";

import { categoriesToLikePatterns } from "./action-categories.ts";

/** Как PostgREST/Postgres понимает шаблон like: `*` — любая строка,
 *  `_` — любой один символ. */
function matches(category: string, code: string): boolean {
  return categoriesToLikePatterns([category]).some((pattern) => {
    const re = pattern
      .split("")
      .map((ch) => (ch === "*" ? ".*" : ch === "_" ? "." : ch.replace(/[.+?^${}()|[\]\\]/g, "\\$&")))
      .join("");
    return new RegExp(`^${re}$`).test(code);
  });
}

test("обязательное чтение: просьба перечитать и напоминание — «Создание»", () => {
  assert.ok(matches("created", "kb_page.reread_requested"));
  assert.ok(matches("created", "kb_page.reminder_sent"));
});

test("обязательное чтение: «Не нужно» — «Изменение»", () => {
  assert.ok(matches("changed", "kb_page.reread_dismissed"));
});

test("отправленные оповещения кассы и гостей — тоже «Создание»", () => {
  assert.ok(matches("created", "cash.control.alert_sent"));
  assert.ok(matches("created", "crm.guest.notification_sent"));
});

test("зарплата: дата приёма из карточки — «Изменение», дописанные в план — «Создание»", () => {
  assert.ok(matches("changed", "payroll.employee.hired_on_synced"));
  assert.ok(matches("changed", "stock.writeoffs.synced"));
  assert.ok(matches("created", "payroll.payout_plan.rows_added"));
  assert.ok(!matches("created", "payroll.adjustment.photo_added"));
});

test("гости: слияние карточек и «разные гости» — «Изменение»", () => {
  assert.ok(matches("changed", "crm.guest.merged"));
  assert.ok(matches("changed", "crm.guest.dup_kept"));
});

test("гости: удаление отметки Notion и перенос игр в анкету — «Изменение»", () => {
  assert.ok(matches("changed", "crm.guest.notion_pref_removed"));
  assert.ok(matches("changed", "crm.guest.notion_games_moved"));
  assert.ok(!matches("deleted", "crm.guest.notion_pref_removed"));
  assert.ok(!matches("moved", "crm.guest.notion_games_moved"));
});

test("гости: вкладки статусов — связались и «Не беспокоить» — «Изменение»", () => {
  assert.ok(matches("changed", "crm.guest.contacted"));
  assert.ok(matches("changed", "crm.guest.dnd_set"));
  assert.ok(matches("changed", "crm.guest.dnd_cleared"));
  assert.ok(!matches("deleted", "crm.guest.dnd_cleared"));
});

test("гости: перенос из Glide и Notion — «Создание»", () => {
  assert.ok(matches("created", "crm.guest.legacy_imported"));
  assert.ok(matches("created", "crm.guest.notion_imported"));
});

test("гости: удаление гостей без чеков Quick Resto — «Удаление»", () => {
  assert.ok(matches("deleted", "crm.guest.deleted"));
  assert.ok(!matches("deleted", "crm.guest.note_added"));
});

test("сохранённые настройки разделов — «Изменение»", () => {
  assert.ok(matches("changed", "crm.guest.taste_saved"));
  assert.ok(matches("changed", "crm.guest.rules_saved"));
  assert.ok(matches("changed", "finance.settlement.settings_saved"));
});

test("сотрудник подключил Telegram — «Изменение»", () => {
  assert.ok(matches("changed", "staff.telegram.connected"));
});

test("расхождение в чатах скрыли или вернули — «Изменение»", () => {
  assert.ok(matches("changed", "staff.chats.hidden"));
  assert.ok(matches("changed", "staff.chats.shown"));
});

test("зарплата: комментарий отмечен рассмотренным — «Изменение»", () => {
  assert.ok(matches("changed", "payroll.adjustment.comment_reviewed"));
});
