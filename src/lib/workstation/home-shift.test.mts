import assert from "node:assert/strict";
import { test } from "node:test";

import { lateMinutes, shiftRows, shiftStatus, shiftStatusLabel, shiftSummary, shiftSummaryParts, type StationShiftRaw } from "./home-shift.ts";

// Москва UTC+3: 18:00 МСК = 15:00 UTC.
const START = "2026-11-30T15:00:00Z";
const at = (hhmmss: string) => new Date(`2026-11-30T${hhmmss}Z`);

test("пришёл до начала — пришёл", () => {
  assert.deepEqual(shiftStatus({ startsAt: START, arrivedAt: "2026-11-30T14:55:00Z" }, at("15:30:00")), {
    kind: "arrived",
    at: "2026-11-30T14:55:00Z",
  });
});

test("пришёл на 7 минут позже — опоздал на 7 мин", () => {
  assert.deepEqual(shiftStatus({ startsAt: START, arrivedAt: "2026-11-30T15:07:00Z" }, at("15:30:00")), {
    kind: "late",
    at: "2026-11-30T15:07:00Z",
    minutes: 7,
  });
});

test("минуты округляются, как в зарплате: 0:29 — вовремя, 0:40 — опоздание на 1 мин", () => {
  assert.deepEqual(shiftStatus({ startsAt: START, arrivedAt: "2026-11-30T15:00:29Z" }, at("15:30:00")), {
    kind: "arrived",
    at: "2026-11-30T15:00:29Z",
  });
  assert.deepEqual(shiftStatus({ startsAt: START, arrivedAt: "2026-11-30T15:00:40Z" }, at("15:30:00")), {
    kind: "late",
    at: "2026-11-30T15:00:40Z",
    minutes: 1,
  });
  assert.equal(lateMinutes(START, "2026-11-30T14:50:00Z"), 0);
  assert.equal(lateMinutes(START, "2026-11-30T15:16:30Z"), 17);
});

test("смена началась, отметки нет — не отметился", () => {
  assert.deepEqual(shiftStatus({ startsAt: START, arrivedAt: null }, at("15:10:00")), { kind: "absent" });
  assert.deepEqual(shiftStatus({ startsAt: START, arrivedAt: null }, at("15:00:00")), { kind: "absent" });
});

test("смена ещё не началась — смена в …", () => {
  assert.deepEqual(shiftStatus({ startsAt: START, arrivedAt: null }, at("14:00:00")), {
    kind: "upcoming",
    startsAt: START,
  });
});

test("подписи по роду и тон", () => {
  const tz = "Europe/Moscow";
  const arrived = { kind: "arrived", at: "2026-11-30T14:52:00Z" } as const;
  assert.deepEqual(shiftStatusLabel(arrived, "male", tz), { text: "Пришёл 17:52", tone: "success" });
  assert.deepEqual(shiftStatusLabel(arrived, "female", tz), { text: "Пришла 17:52", tone: "success" });
  assert.deepEqual(shiftStatusLabel(arrived, null, tz), { text: "Пришёл(а) 17:52", tone: "success" });

  const late = { kind: "late", at: "2026-11-30T15:14:00Z", minutes: 14 } as const;
  assert.deepEqual(shiftStatusLabel(late, "male", tz), { text: "Опоздал на 14 мин", tone: "warning" });
  assert.deepEqual(shiftStatusLabel(late, "female", tz), { text: "Опоздала на 14 мин", tone: "warning" });
  assert.deepEqual(shiftStatusLabel(late, null, tz), { text: "Опоздал(а) на 14 мин", tone: "warning" });

  assert.deepEqual(shiftStatusLabel({ kind: "absent" }, "male", tz), { text: "Не отметился", tone: "danger" });
  assert.deepEqual(shiftStatusLabel({ kind: "absent" }, "female", tz), { text: "Не отметилась", tone: "danger" });
  assert.deepEqual(shiftStatusLabel({ kind: "absent" }, null, tz), { text: "Не отметился(ась)", tone: "danger" });

  assert.deepEqual(shiftStatusLabel({ kind: "upcoming", startsAt: "2026-11-30T17:00:00Z" }, "female", tz), {
    text: "Смена в 20:00",
    tone: "neutral",
  });
});

test("строки блока: время смены, должность, неизвестный род", () => {
  const raw: StationShiftRaw[] = [
    {
      shiftId: "s1",
      userId: "u1",
      casualId: null,
      name: "Игорь Савин",
      avatarUrl: null,
      role: "Кальянный мастер",
      gender: "male",
      startsAt: "2026-11-30T13:00:00Z",
      endsAt: "2026-11-30T23:00:00Z",
      arrivedAt: "2026-11-30T12:52:00Z",
    },
    {
      shiftId: "s2",
      userId: null,
      casualId: "c1",
      name: "Подменный",
      avatarUrl: null,
      role: null,
      gender: "other",
      startsAt: "2026-11-30T15:00:00Z",
      endsAt: "2026-12-01T01:00:00Z",
      arrivedAt: null,
    },
  ];
  const rows = shiftRows(raw, at("15:30:00"), "Europe/Moscow", ["s2"]);
  assert.deepEqual(rows[0], {
    key: "s1",
    name: "Игорь Савин",
    avatarUrl: null,
    sub: "Кальянный мастер · 16:00–02:00",
    status: { text: "Пришёл 15:52", tone: "success" },
    birthday: false,
    firstShift: false,
  });
  assert.equal(rows[1].firstShift, true);
  assert.equal(rows[1].sub, "18:00–04:00");
  assert.deepEqual(rows[1].status, { text: "Не отметился(ась)", tone: "danger" });
});

test("плитка «На смене»: пришли (с опоздавшими), опоздали, не пришли; будущие — только в «из»", () => {
  const now = at("15:30:00");
  const s = shiftSummary(
    [
      { startsAt: START, arrivedAt: "2026-11-30T14:55:00Z" },
      { startsAt: START, arrivedAt: "2026-11-30T15:16:00Z" },
      { startsAt: START, arrivedAt: "2026-11-30T15:26:00Z" },
      { startsAt: START, arrivedAt: null },
      { startsAt: "2026-11-30T17:00:00Z", arrivedAt: null },
    ],
    now,
  );
  assert.deepEqual(s, { arrived: 3, total: 5, late: 2, absent: 1 });
  assert.deepEqual(shiftSummaryParts(s), [
    { text: "2\u00a0опоздали", warning: true },
    { text: "1\u00a0ещё не пришёл", warning: false },
  ]);
});

const hint = (s: Parameters<typeof shiftSummaryParts>[0]) => shiftSummaryParts(s).map((p) => p.text).join(" · ") || null;

test("подпись плитки «На смене»", () => {
  assert.equal(hint({ arrived: 0, total: 0, late: 0, absent: 0 }), null);
  assert.equal(hint({ arrived: 3, total: 4, late: 0, absent: 0 }), "Все вовремя");
  assert.equal(hint({ arrived: 0, total: 2, late: 0, absent: 0 }), "Смены ещё не начались");
  assert.equal(hint({ arrived: 1, total: 6, late: 1, absent: 5 }), "1\u00a0опоздал · 5\u00a0ещё не пришли");
  assert.equal(hint({ arrived: 0, total: 22, late: 0, absent: 21 }), "21\u00a0ещё не пришёл");
});

test("строки блока: торт у именинника — только по признаку из базы", () => {
  const row = {
    shiftId: "s1",
    userId: "u1",
    casualId: null,
    name: "Никита",
    avatarUrl: null,
    role: null,
    gender: "male",
    startsAt: "2026-11-30T13:00:00Z",
    endsAt: "2026-11-30T23:00:00Z",
    arrivedAt: null,
  } satisfies StationShiftRaw;
  const [yes, no, unknown] = shiftRows(
    [{ ...row, birthday: true }, { ...row, shiftId: "s2", birthday: false }, { ...row, shiftId: "s3" }],
    at("15:30:00"),
    "Europe/Moscow",
  );
  assert.equal(yes.birthday, true);
  assert.equal(no.birthday, false);
  assert.equal(unknown.birthday, false);
});
