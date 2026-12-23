import { test } from "node:test";
import assert from "node:assert/strict";
import { STATION_HOME, STATION_PATHS, isStationNavActive, isStationNotification, isStationPath } from "./station-paths.ts";

test("разделы станции — Главная, Резервы, Гости, График, База знаний, Списания", () => {
  assert.deepEqual(
    STATION_PATHS.map((s) => s.path),
    ["/station", "/crm/hall", "/crm/guests", "/schedule", "/knowledge", "/documents/writeoffs", "/documents/cooking", "/documents/processing", "/documents/supplies"],
  );
  assert.equal(STATION_HOME, "/station");
});

test("график — только сам раздел, без подпутей", () => {
  assert.equal(isStationPath("/schedule"), true);
  assert.equal(isStationPath("/schedule?view=tasks"), true);
  assert.equal(isStationPath("/schedule/templates"), false);
  assert.equal(isStationPath("/schedule/attendance"), false);
  assert.equal(isStationPath("/station"), true);
  assert.equal(isStationPath("/knowledge/abc"), true);
});

test("раздел и его подпути разрешены", () => {
  assert.equal(isStationPath("/crm/hall"), true);
  assert.equal(isStationPath("/crm/hall/"), true);
  assert.equal(isStationPath("/crm/guests"), true);
  assert.equal(isStationPath("/crm/guests/123"), true);
});

test("строка запроса и якорь не мешают", () => {
  assert.equal(isStationPath("/crm/hall?x=1"), true);
  assert.equal(isStationPath("/crm/guests?create=1#top"), true);
  assert.equal(isStationPath("/finance?to=/crm/hall"), false);
});

test("похожий префикс — не раздел станции", () => {
  assert.equal(isStationPath("/crm/guestsX"), false);
  assert.equal(isStationPath("/crm/hall-old"), false);
  assert.equal(isStationPath("/crm"), false);
});

test("списания: свои акты открыты, журнал списаний — нет", () => {
  assert.equal(isStationPath("/documents/writeoffs"), true);
  assert.equal(isStationPath("/documents/cooking"), true);
  assert.equal(isStationPath("/documents/processing"), true);
  assert.equal(isStationPath("/documents/supplies"), true);
  assert.equal(isStationPath("/documents/writeoffs?create=1"), true);
  assert.equal(isStationPath("/documents"), false);
  assert.equal(isStationPath("/documents/inventory"), false);
});

test("прочие разделы закрыты", () => {
  for (const path of ["/", "/dashboard", "/finance", "/finance/transactions", "/profile", "/notifications"]) {
    assert.equal(isStationPath(path), false, path);
  }
});

test("экран станции и /api разрешены", () => {
  assert.equal(isStationPath("/workstation"), true);
  assert.equal(isStationPath("/workstation/pin"), true);
  assert.equal(isStationPath("/api/media"), true);
  assert.equal(isStationPath("/apix"), false);
});

test("пустой путь и мусор — не раздел", () => {
  assert.equal(isStationPath(""), false);
  assert.equal(isStationPath("crm/hall"), false);
});

test("уведомления на станции — только о гостях", () => {
  assert.equal(isStationNotification("crm.guest.birthday"), true);
  assert.equal(isStationNotification("crm.guest.due"), true);
  assert.equal(isStationNotification("crm.guests"), false);
  assert.equal(isStationNotification("crm.reservation.created"), false);
  assert.equal(isStationNotification("payroll.paid"), false);
  assert.equal(isStationNotification("candidate.new"), false);
});

test("exact — только точный путь; похожий префикс станции — нет", () => {
  assert.equal(isStationPath("/schedule/"), false);
  assert.equal(isStationPath("/stationx"), false);
  assert.equal(isStationPath("/station/"), true);
});

test("пункт меню станции: График и Задачи различаются видом", () => {
  assert.equal(isStationNavActive("/schedule?view=tasks", "/schedule", "tasks"), true);
  assert.equal(isStationNavActive("/schedule", "/schedule", "tasks"), false);
  assert.equal(isStationNavActive("/schedule", "/schedule", null), true);
  assert.equal(isStationNavActive("/schedule", "/schedule", "list"), true);
  assert.equal(isStationNavActive("/schedule?view=list", "/schedule", null), true);
  assert.equal(isStationNavActive("/schedule?view=list", "/schedule", "tasks"), false);
  assert.equal(isStationNavActive("/schedule?view=tasks", "/schedule", null), false);
  assert.equal(isStationNavActive("/crm/guests", "/crm/guests/123", null), true);
  assert.equal(isStationNavActive("/crm/guests", "/crm/guestsX", null), false);
  assert.equal(isStationNavActive("/station", "/station", null), true);
  assert.equal(isStationNavActive("/station", "/crm/hall", null), false);
});

test("пункт меню станции: старый адрес «Кого вернуть» — под «Гостями»", () => {
  // /crm/guests/return переадресует на вкладку «Остывают»; подсвечен «Гости».
  assert.equal(isStationNavActive("/crm/guests", "/crm/guests/return", null), true);
  assert.equal(isStationNavActive("/crm/guests", "/crm/guests/123", null), true);
  assert.equal(isStationNavActive("/crm/guests", "/crm/guests", null), true);
});
