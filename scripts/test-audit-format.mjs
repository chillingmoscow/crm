// Regressions from PR 561: calendar dates, shared enums and identifiable diffs.
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.mjs";
const { auditFieldValueLabel, auditFieldLabel, formatAuditDate } = await loadTs("src/lib/audit/labels.ts");
const { VENUE_TYPES } = await loadTs("src/lib/constants.ts");
const originalZone = process.env.TZ;
for (const zone of ["UTC", "America/Los_Angeles", "Pacific/Honolulu", "Europe/Moscow", "Pacific/Kiritimati"]) {
  process.env.TZ = zone;
  // Год пишется только у другого года: прошлые — постоянные, текущий — по часам.
  assert.equal(formatAuditDate("2024-10-01"), "1\u00a0окт\u00a02024", zone);
  assert.equal(formatAuditDate("2024-02-29"), "29\u00a0фев\u00a02024", zone);
  assert.equal(formatAuditDate("2025-01-01"), "1\u00a0янв\u00a02025", zone);
  assert.equal(formatAuditDate(`${new Date().getFullYear()}-07-01`), "1\u00a0июл", zone);
  assert.equal(formatAuditDate("2024-11-29 18:00"), "29\u00a0ноя\u00a02024, 18:00", zone);
}
if (originalZone === undefined) delete process.env.TZ;
else process.env.TZ = originalZone;
assert.equal(formatAuditDate(null), "—");
assert.equal(formatAuditDate("invalid-date"), "invalid-date");
for (const { value, label } of VENUE_TYPES) assert.equal(auditFieldValueLabel("type", value), label);
assert.notEqual(auditFieldValueLabel("type", "restaurant"), auditFieldValueLabel("type", "bar"));
// The renderer falls back to the original value/key rather than hiding new data.
assert.equal(auditFieldValueLabel("type", "future_venue_type"), null);
assert.equal(auditFieldValueLabel("medium", "future_medium"), null);
assert.equal(auditFieldLabel("timezone"), "Часовой пояс");
assert.equal(auditFieldLabel("future_setting"), "Future_setting");
assert.equal(auditFieldValueLabel("medium", "bonus"), "Бонусы");
assert.equal(auditFieldValueLabel("medium", "money"), "Деньги");
assert.equal(auditFieldValueLabel("external_state", "review"), "Ожидает проверки");
assert.equal(auditFieldValueLabel("external_state", "not_required"), "Не требуется");
console.log("PASS: calendar dates across five timezones; venue labels; unknown values and field names preserved; Russian payroll labels");
