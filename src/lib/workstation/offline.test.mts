import { test } from "node:test";
import assert from "node:assert/strict";

import {
  SNAPSHOT_MAX_AGE_MS,
  inSnapshotWindow,
  offlineBannerText,
  preferSnapshot,
  snapshotWindow,
  snapshotsToDrop,
} from "./offline.ts";

test("окно снимков — вчера, сегодня, завтра, послезавтра; через границу месяца", () => {
  assert.deepEqual(snapshotWindow("2026-12-01"), ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]);
  assert.deepEqual(snapshotWindow("2026-12-31"), ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
  assert.equal(inSnapshotWindow("2026-12-03", "2026-12-01"), true);
  assert.equal(inSnapshotWindow("2026-12-04", "2026-12-01"), false);
  assert.equal(inSnapshotWindow("2026-11-29", "2026-12-01"), false);
});

test("выбрасываем старше трёх суток и дни вне окна", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const entries = [
    { key: "v:2026-11-30", date: "2026-11-30", savedAt: now - 60_000 },
    { key: "v:2026-12-01", date: "2026-12-01", savedAt: now - SNAPSHOT_MAX_AGE_MS - 1 },
    { key: "v:2026-12-02", date: "2026-12-02", savedAt: now - SNAPSHOT_MAX_AGE_MS + 1 },
    { key: "v:2026-11-29", date: "2026-11-29", savedAt: now },
    { key: "v:2026-12-10", date: "2026-12-10", savedAt: now },
  ];
  assert.deepEqual(snapshotsToDrop(entries, "2026-12-01", now), ["v:2026-12-01", "v:2026-11-29", "v:2026-12-10"]);
});

test("снимок берём, только если он свежее показанного и не старше трёх суток", () => {
  const now = 1_000_000_000_000;
  assert.equal(preferSnapshot(null, null, now), false, "снимка нет");
  assert.equal(preferSnapshot(now - 5_000, null, now), true, "на экране другой день");
  assert.equal(preferSnapshot(now - 5_000, now - 60_000, now), true, "снимок новее страницы из кэша");
  assert.equal(preferSnapshot(now - 60_000, now - 5_000, now), false, "на экране новее");
  assert.equal(preferSnapshot(now - 60_000, now - 60_000, now), false, "тот же момент — оставляем экран");
  assert.equal(preferSnapshot(now - SNAPSHOT_MAX_AGE_MS - 1, null, now), false, "слишком старый");
});

test("текст плашки: время по часам заведения, дата — если данные не сегодняшние", () => {
  const now = Date.parse("2026-12-01T11:30:00Z"); // 14:30 в Москве
  assert.equal(offlineBannerText(Date.parse("2026-12-01T11:05:00Z"), now, "Europe/Moscow"), "Нет интернета — данные на 14:05");
  assert.equal(
    offlineBannerText(Date.parse("2026-11-30T20:40:00Z"), now, "Europe/Moscow"),
    "Нет интернета — данные на 30.11 23:40",
  );
  // Тот же момент в другом поясе — другая дата.
  assert.equal(
    offlineBannerText(Date.parse("2026-11-30T22:10:00Z"), Date.parse("2026-11-30T23:00:00Z"), "Europe/Moscow"),
    "Нет интернета — данные на 01:10",
  );
  assert.equal(offlineBannerText(null, now, "Europe/Moscow"), "Нет интернета — данные могли устареть");
});
