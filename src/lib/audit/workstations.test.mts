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

const migration = (name: string) =>
  readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), "utf8");
const SQL_456 = migration("456_workstation_registration.sql");
const SQL_463 = migration("463_workstation_home.sql");

test("у каждого кода станции из миграций 456 и 463 есть фраза, и наоборот", () => {
  // Код журнала — третий аргумент ws_audit.
  const codes = [
    ...new Set(
      [SQL_456, SQL_463].flatMap((sql) =>
        [...sql.matchAll(/ws_audit\([^;]*?'(org\.workstation\.[a-z_]+)'/g)].map((m) => m[1]),
      ),
    ),
  ];
  assert.deepEqual(codes.sort(), [
    "org.workstation.activated",
    "org.workstation.blocked",
    "org.workstation.code_issued",
    "org.workstation.codes_reset",
    "org.workstation.created",
    "org.workstation.home_changed",
    "org.workstation.ip_changed",
    "org.workstation.login",
    "org.workstation.logout",
    "org.workstation.pin_locked",
    "org.workstation.revoked",
  ]);
  for (const code of codes) assert.ok(WORKSTATION_AUDIT_CODES.includes(code), `нет фразы для ${code}`);
  for (const code of WORKSTATION_AUDIT_CODES)
    assert.ok(codes.includes(code), `фраза для кода, которого нет в 456 и 463: ${code}`);
});

test("главный экран станции: фраза и категория «Изменение»", () => {
  assert.equal(
    workstationPhrase("org.workstation.home_changed", { blocks: [{ block: "tasks", enabled: true }] }).text,
    "изменил(а) главный экран станции",
  );
  assert.equal(workstationPhrase("org.workstation.home_changed", {}).text, "изменил(а) главный экран станции");
  assert.deepEqual(workstationPhrase("org.workstation.home_changed", {}).lines, []);
  assert.deepEqual(
    workstationPhrase("org.workstation.home_changed", {
      blocks: [
        { block: "tasks", enabled: true },
        { block: "metrics", enabled: true },
        { block: "shift", enabled: true },
        { block: "reservations", enabled: true },
        { block: "payouts", enabled: false },
      ],
    }).lines,
    [
      "Показывать: Задачи на сегодня, Показатели дня, Смена сейчас, Резервы сегодня",
      "Скрыты: Выплаты сегодня",
    ],
  );
  const allHidden = workstationPhrase("org.workstation.home_changed", {
    blocks: ["metrics", "shift", "reservations", "tasks", "payouts"].map((block) => ({ block, enabled: false })),
  });
  assert.equal(allHidden.text, "изменил(а) главный экран станции");
  assert.deepEqual(allHidden.lines, [
    "Все блоки скрыты",
    "Скрыты: Показатели дня, Смена сейчас, Резервы сегодня, Задачи на сегодня, Выплаты сегодня",
  ]);
  assert.ok(categoriesToLikePatterns(["changed"]).some((p) => like(p, "org.workstation.home_changed")));
});

test("коды станции: раздел «Организация» и категория действия", () => {
  const cats = ["created", "changed", "deleted", "restored", "moved"].map((c) => categoriesToLikePatterns([c]));
  for (const code of WORKSTATION_AUDIT_CODES) {
    assert.equal(auditModuleOf(code), "org", code);
    assert.ok(cats.some((list) => list.some((p) => like(p, code))), `${code} не попадает ни в одну категорию`);
  }
  const inCat = (cat: string, code: string) => categoriesToLikePatterns([cat]).some((p) => like(p, code));
  assert.ok(inCat("created", "org.workstation.created"));
  assert.ok(inCat("created", "org.workstation.code_issued"));
  assert.ok(inCat("changed", "org.workstation.activated"));
  assert.ok(inCat("changed", "org.workstation.codes_reset"));
});

test("добавление, код, подключение, отзыв", () => {
  const t = (code: string, d: Record<string, unknown> = { name: "Бар" }) => workstationPhrase(code, d).text;
  assert.equal(t("org.workstation.created"), "добавил(а) рабочую станцию «Бар»");
  assert.equal(t("org.workstation.code_issued"), "выдал(а) код подключения станции «Бар»");
  assert.equal(t("org.workstation.activated"), "подключил(а) рабочую станцию «Бар»");
  assert.equal(t("org.workstation.revoked"), "отозвал(а) рабочую станцию «Бар»");
  // Событий «подтверждение / отклонение / запрос» больше нет.
  for (const gone of ["approved", "rejected", "requested"]) assert.equal(t(`org.workstation.${gone}`), "");
});

test("сброс кодов: системная фраза, станции в строках", () => {
  const p = workstationPhrase("org.workstation.codes_reset", {
    stations: [
      { id: "a", name: "Бар", status: "pending" },
      { id: "b", name: "Зал", status: "active" },
    ],
    misses: 300,
  });
  assert.equal(p.text, "Система сбросила коды подключения станций: слишком много неверных попыток");
  assert.deepEqual(p.lines, ["Станции: «Бар», «Зал»"]);
  assert.deepEqual(workstationPhrase("org.workstation.codes_reset", {}).lines, []);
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

test("уведомления станции зарегистрированы", () => {
  // Типы приходят из ws_notify(станция, тип, …) и ws_notify_venue(заведение, тип, …).
  const types = [
    ...new Set(
      [...SQL_456.matchAll(/ws_notify(?:_venue)?\([^;]*?'(org\.workstation\.[a-z_]+)'/g)].map((m) => m[1]),
    ),
  ];
  assert.deepEqual(types.sort(), [
    "org.workstation.activated",
    "org.workstation.blocked",
    "org.workstation.codes_reset",
    "org.workstation.pin_locked",
    "org.workstation.session_reuse",
  ]);
  for (const type of types) {
    const spec = getNotificationTypeSpec(type);
    assert.equal(spec.verb, null);
    assert.notEqual(spec.icon, getNotificationTypeSpec("unknown.type").icon, type);
  }
  assert.equal(getNotificationTypeSpec("org.workstation.approved").icon, getNotificationTypeSpec("unknown.type").icon);
});

test("звук при отметке прихода (478): фраза включения и выключения, тот же код", () => {
  assert.match(migration("478_station_check_in_sound.sql"), /ws_audit\([^;]*'org\.workstation\.home_changed'/);
  const on = workstationPhrase("org.workstation.home_changed", { checkInSound: true });
  assert.equal(on.text, "включил(а) звук при отметке прихода на станциях");
  assert.deepEqual(on.lines, []);
  assert.equal(
    workstationPhrase("org.workstation.home_changed", { checkInSound: false }).text,
    "выключил(а) звук при отметке прихода на станциях",
  );
});
