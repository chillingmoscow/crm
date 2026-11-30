import { test } from "node:test";
import assert from "node:assert/strict";
import { STATION_HOME, STATION_PATHS, isStationNotification, isStationPath } from "./station-paths.ts";

test("разделы станции — «Резервы» и «Гости»", () => {
  assert.deepEqual([...STATION_PATHS], ["/crm/hall", "/crm/guests"]);
  assert.equal(STATION_HOME, "/crm/hall");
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

test("прочие разделы закрыты", () => {
  for (const path of ["/", "/dashboard", "/finance", "/finance/transactions", "/profile", "/notifications", "/knowledge"]) {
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
