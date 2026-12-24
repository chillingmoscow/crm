import { test } from "node:test";
import assert from "node:assert/strict";

import { NAV_SECTIONS, isNavItemActive, navItemVisible } from "./nav-sections.ts";

test("иконки разделов и пунктов меню не повторяются", () => {
  const seen = new Map<unknown, string>();
  for (const section of NAV_SECTIONS) {
    for (const [name, icon] of [
      [section.label, section.icon] as const,
      ...section.items.map((item) => [`${section.label} / ${item.title}`, item.icon] as const),
    ]) {
      const prev = seen.get(icon);
      assert.equal(prev, undefined, `«${name}» и «${prev}» с одной иконкой`);
      seen.set(icon, name);
    }
  }
});

test("сразу открывают главную страницу только «Люди», «График работы», «Финансы» и «CRM»", () => {
  const withMain = NAV_SECTIONS.filter((s) => s.main).map((s) => s.label);
  assert.deepEqual(withMain, ["Люди", "График работы", "Финансы", "CRM"]);
  for (const section of NAV_SECTIONS.filter((s) => s.main)) {
    assert.ok(
      section.items.some((item) => item.href === section.main),
      `главная страница «${section.label}» должна быть его пунктом`,
    );
  }
});

test("пустого раздела «Аккаунт» в меню и палитре нет", () => {
  const hrefs = NAV_SECTIONS.flatMap((s) => s.items).map((i) => i.href);
  assert.ok(!hrefs.includes("/org/account"));
});

test("«Чатов» в меню нет, а на их странице подсвечены «Сотрудники»", () => {
  const people = NAV_SECTIONS.find((s) => s.label === "Люди");
  assert.ok(people);
  assert.ok(!people.items.some((i) => i.href === "/people/staff/chats"));
  assert.deepEqual(
    people.items.filter((i) => isNavItemActive(people.items, i, "/people/staff/chats")).map((i) => i.title),
    ["Сотрудники"],
  );
});

const navItem = (title: string) => {
  const item = NAV_SECTIONS.flatMap((s) => s.items).find((i) => i.title === title);
  assert.ok(item, `нет пункта «${title}»`);
  return item;
};

test("«Зарплата» видна со своей зарплатой или с зарплатой команды, без права — нет", () => {
  const item = navItem("Зарплата");
  assert.equal(navItemVisible(item, new Set(), "custom_waiter"), false);
  assert.equal(navItemVisible(item, new Set(["payroll.view_own"]), "custom_waiter"), true);
  assert.equal(navItemVisible(item, new Set(["payroll.view"]), "custom_manager"), true);
});

test("со своими допродажами виден только пункт «Допродажи», не «Смены» и «Статистика»", () => {
  const own = new Set(["sales.view_own_upsells"]);
  assert.equal(navItemVisible(navItem("Допродажи"), own, "custom_waiter"), true);
  assert.equal(navItemVisible(navItem("Смены"), own, "custom_waiter"), false);
  assert.equal(navItemVisible(navItem("Статистика"), own, "custom_waiter"), false);
  assert.equal(navItemVisible(navItem("Допродажи"), new Set(["sales.view_shifts"]), "custom_manager"), true);
});

test("в меню нет допуска по коду должности — только права", () => {
  for (const section of NAV_SECTIONS) {
    assert.equal(section.roles, undefined, section.label);
    for (const item of section.items) assert.equal(item.roles, undefined, `${section.label} / ${item.title}`);
  }
});

test("«Задачи» видны проверяющему чек-листы", () => {
  assert.equal(navItemVisible(navItem("Задачи"), new Set(["schedule.review"]), "custom_senior"), true);
});

test("подсветка пунктов CRM: вкладки гостей — пункт «Гости», «Кого вернуть» в меню нет", () => {
  const crm = NAV_SECTIONS.find((s) => s.label === "CRM");
  assert.ok(crm);
  assert.deepEqual(crm.items.map((i) => i.title), ["Резервы", "Гости"]);
  const active = (pathname: string) =>
    crm.items.filter((i) => isNavItemActive(crm.items, i, pathname)).map((i) => i.title);
  // /crm/guests/return — переадресация на вкладку «Остывают» «Гостей».
  assert.deepEqual(active("/crm/guests/return"), ["Гости"]);
  assert.deepEqual(active("/crm/guests/123"), ["Гости"]);
  assert.deepEqual(active("/crm/guests"), ["Гости"]);
  assert.deepEqual(active("/crm/hall"), ["Резервы"]);
});

test("isNavItemActive: вложенный пункт забирает подсветку у общего", () => {
  const parent = { title: "Общий", href: "/a", icon: NAV_SECTIONS[0].icon };
  const child = { title: "Вложенный", href: "/a/b", icon: NAV_SECTIONS[0].icon };
  const items = [parent, child];
  assert.equal(isNavItemActive(items, child, "/a/b"), true);
  assert.equal(isNavItemActive(items, parent, "/a/b"), false);
  assert.equal(isNavItemActive(items, parent, "/a/1"), true);
  assert.equal(isNavItemActive(items, child, "/a/1"), false);
});

test("акты списаний и приготовлений — отдельные пункты, у каждого своё право", () => {
  const writeoffOnly = new Set(["stock.create_acts"]);
  assert.equal(navItemVisible(navItem("Акты списаний"), writeoffOnly, "custom_waiter"), true);
  assert.equal(navItemVisible(navItem("Акты приготовлений"), writeoffOnly, "custom_waiter"), false);
  const own = new Set(["stock.create_acts", "stock.create_cooking"]);
  assert.equal(navItemVisible(navItem("Акты списаний"), own, "custom_waiter"), true);
  assert.equal(navItemVisible(navItem("Акты приготовлений"), own, "custom_waiter"), true);
  // Журнал списаний открыт и без права оформлять; у приготовлений журнала Quick Resto нет.
  const viewer = new Set(["inventory.view_results"]);
  assert.equal(navItemVisible(navItem("Акты списаний"), viewer, "custom_manager"), true);
  assert.equal(navItemVisible(navItem("Акты приготовлений"), viewer, "custom_manager"), false);
});
