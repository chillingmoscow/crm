import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { categoriesToLikePatterns } from "./action-categories.ts";
import { auditModuleOf } from "./modules.ts";
import { WORKSTATION_AUDIT_CODES, workstationPhrase } from "./workstations-text.ts";
import { getNotificationTypeSpec } from "../notifications/registry.ts";

const like = (pattern: string, code: string) =>
  new RegExp(
    `^${pattern
      .split("")
      .map((ch) => (ch === "*" ? ".*" : ch === "_" ? "." : ch.replace(/[.+?^${}()|[\]\\]/g, "\\$&")))
      .join("")}$`,
  ).test(code);

test("у каждого кода станции из миграции 448 есть фраза", () => {
  const sql = readFileSync(
    new URL("../../../supabase/migrations/448_workstation_registration.sql", import.meta.url),
    "utf8",
  );
  // Коды журнала — третий аргумент ws_audit; типы уведомлений (ws_notify) — отдельный список.
  const codes = [
    ...new Set([...sql.matchAll(/ws_audit\([^;]*?'(org\.workstation\.[a-z_]+)'/g)].map((m) => m[1])),
  ];
  assert.ok(codes.length >= 8, "коды в 448 не найдены");
  for (const code of codes) assert.ok(WORKSTATION_AUDIT_CODES.includes(code), `нет фразы для ${code}`);
  // И наоборот: фраз для кодов, которых база не пишет, нет.
  for (const code of WORKSTATION_AUDIT_CODES.filter((c) => c.startsWith("org.workstation.")))
    assert.ok(codes.includes(code), `фраза для кода, которого нет в 448: ${code}`);
});

test("коды станции: раздел «Организация» и категория действия", () => {
  const cats = ["created", "changed", "deleted", "restored", "moved"].map((c) => categoriesToLikePatterns([c]));
  for (const code of WORKSTATION_AUDIT_CODES) {
    assert.equal(auditModuleOf(code), code.startsWith("role.") ? "roles" : "org", code);
    assert.ok(cats.some((list) => list.some((p) => like(p, code))), `${code} не попадает ни в одну категорию`);
  }
  assert.equal(auditModuleOf("role.station_only_changed"), "roles");
  assert.ok(cats.some((list) => list.some((p) => like(p, "role.station_only_changed"))));
});

test("подтверждение, отклонение, отзыв", () => {
  assert.equal(workstationPhrase("org.workstation.approved", { name: "Бар" }).text, "подтвердил(а) рабочую станцию «Бар»");
  assert.equal(workstationPhrase("org.workstation.rejected", { name: "Бар" }).text, "отклонил(а) запрос рабочей станции «Бар»");
  assert.equal(workstationPhrase("org.workstation.revoked", { name: "Бар" }).text, "отозвал(а) рабочую станцию «Бар»");
  assert.equal(workstationPhrase("org.workstation.requested", { name: "Бар" }).text, "");
});

test("подтверждение с другим именем из запроса: показываем исходное", () => {
  const p = workstationPhrase("org.workstation.approved", { name: "Бар", requestName: "Компьютер 1" });
  assert.deepEqual(p.lines, ["Имя в запросе: «Компьютер 1»"]);
  assert.deepEqual(workstationPhrase("org.workstation.approved", { name: "Бар", requestName: "Бар" }).lines, []);
});

test("блокировка: причины", () => {
  const t = (reason: unknown) => workstationPhrase("org.workstation.blocked", { name: "Бар", reason }).text;
  assert.equal(t("key_reuse"), "заблокировал(а) станцию «Бар»: ключ использован на двух компьютерах");
  assert.equal(t("foreign_browser"), "заблокировал(а) станцию «Бар»: вход станции перенесён в другой браузер");
  // Повторный токен входа станцию больше не блокирует — это выход, а не причина блокировки.
  assert.equal(t("session_reuse"), "заблокировал(а) станцию «Бар»");
  assert.equal(t("что-то новое"), "заблокировал(а) станцию «Бар»");
  assert.equal(t(undefined), "заблокировал(а) станцию «Бар»");
});

test("вход и выход", () => {
  assert.equal(workstationPhrase("org.workstation.login", { name: "Бар" }).text, "начал(а) работу на станции «Бар»");
  const out = (reason: unknown) => workstationPhrase("org.workstation.logout", { name: "Бар", reason }).text;
  assert.equal(out("manual"), "завершил(а) работу на станции «Бар»");
  assert.equal(out("day_end"), "завершил(а) работу на станции «Бар»: вход закрыт в конце рабочего дня");
  assert.equal(out("session_lost"), "завершил(а) работу на станции «Бар»: вход перестал действовать");
  assert.equal(
    out("session_reuse"),
    "завершил(а) работу на станции «Бар»: вход открыт на другом устройстве — вход закрыт",
  );
  assert.equal(out("replaced"), "завершил(а) работу на станции «Бар»: на станции вошёл другой сотрудник");
  assert.equal(out("неизвестно"), "завершил(а) работу на станции «Бар»");
});

test("5 неверных ПИНов и новый адрес", () => {
  assert.equal(
    workstationPhrase("org.workstation.pin_locked", { name: "Бар", failures: 5, lockedMinutes: 5 }).text,
    "заблокировал(а) ввод ПИН на станции «Бар»: 5 неверных ПИНов, на 5 минут",
  );
  assert.equal(
    workstationPhrase("org.workstation.pin_locked", { name: "Бар" }).text,
    "заблокировал(а) ввод ПИН на станции «Бар»: 5 неверных ПИНов, на 5 минут",
  );
  assert.equal(
    workstationPhrase("org.workstation.ip_changed", { name: "Бар", from: "1.1.1.1", to: "2.2.2.2" }).text,
    "заметил(а), что станция «Бар» работает с нового адреса 2.2.2.2",
  );
  assert.equal(
    workstationPhrase("org.workstation.ip_changed", { name: "Бар" }).text,
    "заметил(а), что станция «Бар» работает с нового адреса",
  );
});

test("без имени станции фраза не ломается", () => {
  assert.equal(workstationPhrase("org.workstation.revoked", {}).text, "отозвал(а) рабочую станцию");
  assert.equal(workstationPhrase("org.workstation.login", {}).text, "начал(а) работу на рабочей станции");
});

test("переключатель «только с рабочей станции» у роли", () => {
  assert.equal(
    workstationPhrase("role.station_only_changed", { name: "Хостес", station_only: true }).text,
    "включил(а) для должности «Хостес» вход только с рабочей станции",
  );
  assert.equal(
    workstationPhrase("role.station_only_changed", { name: "Хостес", station_only: false }).text,
    "выключил(а) для должности «Хостес» вход только с рабочей станции",
  );
});

test("уведомления станции зарегистрированы", () => {
  const sql = readFileSync(
    new URL("../../../supabase/migrations/448_workstation_registration.sql", import.meta.url),
    "utf8",
  );
  const types = [...new Set([...sql.matchAll(/ws_notify\([^;]*?'(org\.workstation\.[a-z_]+)'/g)].map((m) => m[1]))];
  assert.deepEqual(types.sort(), [
    "org.workstation.approved",
    "org.workstation.blocked",
    "org.workstation.pin_locked",
    "org.workstation.session_reuse",
  ]);
  for (const type of types) {
    const spec = getNotificationTypeSpec(type);
    assert.equal(spec.verb, null);
    assert.notEqual(spec.icon, getNotificationTypeSpec("unknown.type").icon, type);
  }
});
