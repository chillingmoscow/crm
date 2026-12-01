import { test } from "node:test";
import assert from "node:assert/strict";

import { CHECK_IN_TONES, checkInTone, playCheckInTone, unlockCheckInSound } from "./check-in-sound.ts";

const shift = { start: "18:00", end: "02:00", role: null, ended: false };

test("тон: вовремя, опоздание, без смены, повтор", () => {
  assert.equal(checkInTone({ status: "marked", shift, lateMinutes: 0 }), "onTime");
  assert.equal(checkInTone({ status: "marked", shift, lateMinutes: 12 }), "late");
  assert.equal(checkInTone({ status: "marked", shift: null, lateMinutes: null }), "quiet");
  // Повторный ПИН — спокойно, даже если отметка была с опозданием.
  assert.equal(checkInTone({ status: "already", shift, lateMinutes: 12 }), "quiet");
  assert.equal(checkInTone({ status: "already", shift, lateMinutes: 0 }), "quiet");
});

test("вовремя — две ноты вверх; опоздание — одна, тише; без смены — тише всех", () => {
  const { onTime, late, quiet } = CHECK_IN_TONES;
  assert.equal(onTime.notes.length, 2);
  assert.ok(onTime.notes[1].freq > onTime.notes[0].freq);
  assert.ok(onTime.notes[1].at > onTime.notes[0].at);
  assert.equal(late.notes.length, 1);
  assert.ok(late.gain < onTime.gain && quiet.gain < late.gain);
  for (const spec of Object.values(CHECK_IN_TONES))
    for (const n of spec.notes) assert.ok(n.dur > 0 && n.dur <= 0.6, "короткий звук");
});

test("вне браузера: ничего не делает и не падает", () => {
  assert.doesNotThrow(() => playCheckInTone("onTime"));
  const off = unlockCheckInSound();
  assert.doesNotThrow(off);
});

test("день рождения: фанфары при первой отметке (и с опозданием), повтор — тихо", () => {
  assert.equal(checkInTone({ status: "marked", shift: {}, lateMinutes: 10, birthday: true }), "birthday");
  assert.equal(checkInTone({ status: "marked", shift: null, lateMinutes: null, birthday: true }), "birthday");
  assert.equal(checkInTone({ status: "already", shift: {}, lateMinutes: 0, birthday: true }), "quiet");
  assert.equal(checkInTone({ status: "marked", shift: {}, lateMinutes: 0, birthday: false }), "onTime");
  const fanfare = CHECK_IN_TONES.birthday;
  assert.ok(fanfare.notes.length >= 3, "фанфары — несколько нот");
  const end = Math.max(...fanfare.notes.map((n) => n.at + n.dur));
  assert.ok(end <= 1.5, "короткие");
});
