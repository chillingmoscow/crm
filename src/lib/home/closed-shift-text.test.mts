import assert from "node:assert/strict";
import test from "node:test";

import { closedShiftText, lastClosedShift, type ShiftDay } from "./closed-shift-text.ts";

const nb = (s: string) => s.replace(/\u00a0/g, " ");
const day = (date: string, turnover: number | null, closed = true): ShiftDay => ({ date, turnover, closed });

test("смена закрыта ночью: сумма и сравнение с тем же днём недели", () => {
  // 20 декабря 2026 — воскресенье.
  const shift = { date: "2026-12-20", turnover: 115245, previous: 140500 };
  assert.equal(nb(closedShiftText(shift, "2026-12-20")), "Смена закрыта, 115 245 ₽, на 18 % ниже прошлого воскресенья");
  assert.equal(
    nb(closedShiftText({ ...shift, previous: 100000 }, "2026-12-21")),
    "Вчерашняя смена закрыта, 115 245 ₽, на 15 % выше прошлого воскресенья",
  );
});

test("после полуночи смену называет день недели, а не «вчера»", () => {
  // Среда 23 декабря, 03:40: рабочий день ещё вторник, последняя закрытая смена — понедельник.
  assert.equal(
    nb(closedShiftText({ date: "2026-12-21", turnover: 89910, previous: null }, "2026-12-22", "2026-12-23")),
    "Смена за понедельник закрыта, 89 910 ₽",
  );
  assert.equal(
    nb(closedShiftText({ date: "2026-12-22", turnover: 89910, previous: null }, "2026-12-22", "2026-12-23")),
    "Смена закрыта, 89 910 ₽",
  );
});

test("женский род дней, равные суммы, без сравнения", () => {
  assert.equal(
    nb(closedShiftText({ date: "2026-12-18", turnover: 90000, previous: 100000 }, "2026-12-18")),
    "Смена закрыта, 90 000 ₽, на 10 % ниже прошлой пятницы",
  );
  assert.equal(
    nb(closedShiftText({ date: "2026-12-16", turnover: 100100, previous: 100000 }, "2026-12-16")),
    "Смена закрыта, 100 100 ₽, как в прошлую среду",
  );
  assert.equal(
    nb(closedShiftText({ date: "2026-12-19", turnover: 80000, previous: null }, "2026-12-21")),
    "Смена 19 декабря закрыта, 80 000 ₽",
  );
});

test("последняя закрытая: идущая, пустая и старая смены не подходят", () => {
  const days = [
    day("2026-12-13", 140500),
    day("2026-12-14", null),
    day("2026-12-20", 115245),
    day("2026-12-21", 0),
    day("2026-12-22", 30000, false),
  ];
  assert.deepEqual(lastClosedShift(days, "2026-12-22"), { date: "2026-12-20", turnover: 115245, previous: 140500 });
  // Неделю назад смена не досчитана — сравнивать не с чем.
  assert.equal(lastClosedShift([day("2026-12-13", 5000, false), day("2026-12-20", 115245)], "2026-12-20")?.previous, null);
  assert.equal(lastClosedShift([day("2026-12-13", 140500)], "2026-12-22"), null);
  assert.equal(lastClosedShift([], "2026-12-22"), null);
});
