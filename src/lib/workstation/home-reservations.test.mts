import { test } from "node:test";
import assert from "node:assert/strict";
import type { HallDayReservation, HallGuest } from "../hall/map.ts";
import { pickUpcoming, reservationMarks, reservationsDayStats, reservationsEmptyText, reservationsFooter, staleText, tablesText } from "./home-reservations.ts";

function r(id: string, startMin: number, state: HallDayReservation["state"], tableIds = [`t-${id}`]): HallDayReservation {
  return {
    id, revision: 1, tableIds, guestId: null, startMin, durationMin: 120, partySize: 2,
    state, confirmed: true, arrivedMin: null, finishedMin: null, channel: "call",
    guest: null, wishes: null, cars: [], deposit: null, hookah: null, rulesAck: false,
    needsPass: false, pass: null, companions: [], wants: { console: null, vip: false },
  };
}

test("пять ближайших «ждём», остальные — счётчиком; сидящие — числом столов", () => {
  const booked = [19, 20, 21, 22, 23, 24, 25].map((h, i) => r(`b${i}`, h * 60, "booked"));
  const seated = [r("s1", 17 * 60, "seated", ["t1", "t2"]), r("s2", 18 * 60, "seated", ["t3"])];
  const out = pickUpcoming([...seated, r("c", 19 * 60 + 30, "cancelled"), ...booked.reverse()], 18 * 60);
  assert.deepEqual(out.rows.map((x) => x.id), ["b0", "b1", "b2", "b3", "b4"]);
  assert.equal(out.restCount, 2);
  assert.equal(out.restAfter, "00:00");
  assert.equal(out.seatedTables, 3);
});

test("опоздавшие (начало в прошлом, ещё ждём) — первыми", () => {
  const out = pickUpcoming([r("later", 21 * 60, "booked"), r("late", 18 * 60, "booked")], 19 * 60);
  assert.deepEqual(out.rows.map((x) => x.id), ["late", "later"]);
  assert.equal(out.restCount, 0);
  assert.equal(out.restAfter, null);
});

test("стол на двух сидящих резервах считается один раз; лимит задаётся", () => {
  const out = pickUpcoming(
    [r("a", 600, "seated", ["t1"]), r("b", 610, "seated", ["t1", "t2"]), r("c", 700, "booked"), r("d", 710, "booked")],
    600,
    1,
  );
  assert.equal(out.seatedTables, 2);
  assert.deepEqual(out.rows.map((x) => x.id), ["c"]);
  assert.equal(out.restCount, 1);
  assert.equal(out.restAfter, "11:50");
});

test("пометки: день рождения, депозит, пожелания — как на карточке стола", () => {
  const guest = { flags: { regular: false, faceId: false, birthdayToday: true, oftenLate: false } } as HallGuest;
  const x = {
    ...r("x", 600, "booked"), guest, wishes: "аллергия на орехи",
    deposit: { calculated: 10000, final: 10000, reason: null, changedBy: null },
  };
  assert.deepEqual(reservationMarks(x), ["день рождения", "депозит 10\u00a0000\u00a0₽", "аллергия на орехи"]);
  assert.deepEqual(reservationMarks({ ...r("y", 600, "booked"), deposit: { calculated: 0, final: 0, reason: null, changedBy: null } }), []);
});

test("строка внизу: остаток и сидящие, каждая часть — только когда есть", () => {
  const norm = (s: string | null) => s?.replace(/ /g, " ") ?? null;
  assert.equal(norm(reservationsFooter({ restCount: 3, restAfter: "22:00", seatedTables: 6 })), "Ещё 3 резерва после 22:00 · сейчас сидят за 6 столами");
  assert.equal(norm(reservationsFooter({ restCount: 0, restAfter: null, seatedTables: 1 })), "Сейчас сидят за 1 столом");
  assert.equal(norm(reservationsFooter({ restCount: 1, restAfter: "23:30", seatedTables: 0 })), "Ещё 1 резерв после 23:30");
  assert.equal(reservationsFooter({ restCount: 0, restAfter: null, seatedTables: 0 }), null);
});

test("опоздавший на 30 мин — первым; на 90 мин — не в списке и не в счётчике", () => {
  const now = 20 * 60;
  const out = pickUpcoming(
    [r("next", 21 * 60, "booked"), r("late30", now - 30, "booked"), r("late90", now - 90, "booked"), r("later", 22 * 60, "booked")],
    now,
    2,
  );
  assert.deepEqual(out.rows.map((x) => x.id), ["late30", "next"]);
  assert.equal(out.restCount, 1);
  assert.equal(out.restAfter, "22:00");
  assert.equal(out.staleCount, 1);
});

test("только скрытые опоздавшие — «Ближайших резервов нет» и ссылка на «Резервы»", () => {
  const now = 22 * 60;
  const out = pickUpcoming([r("a", 19 * 60, "booked"), r("b", 20 * 60, "booked"), r("s", 21 * 60, "seated")], now);
  assert.deepEqual(out.rows, []);
  assert.equal(out.staleCount, 2);
  assert.equal(reservationsEmptyText(out), "Ближайших резервов нет");
  assert.equal(staleText(out.staleCount), "2 не пришли — в «Резервах»");
  assert.equal(staleText(1), "1 не пришёл — в «Резервах»");
  assert.equal(staleText(21), "21 не пришёл — в «Резервах»");
  assert.equal(staleText(11), "11 не пришли — в «Резервах»");
  assert.equal(reservationsEmptyText({ staleCount: 0 }), "Резервов на сегодня нет");
  assert.equal(staleText(0), null);
});

test("столы: номер — «Стол N», код с именем — как есть", () => {
  assert.equal(tablesText(["1"]), "Стол 1");
  assert.equal(tablesText(["2", "5"]), "Столы 2, 5");
  assert.equal(tablesText(["VIP-1"]), "VIP-1");
  assert.equal(tablesText([]), "Без стола");
});

test("цифры дня: ждём (без давно опоздавших), сидят (с прошлым днём), за день без отменённых", () => {
  const reservations = [
    r("b1", 20 * 60, "booked"),
    r("b2", 18 * 60 + 30, "booked"),
    r("old", 16 * 60, "booked"),
    r("s1", 17 * 60, "seated"),
    r("f", 15 * 60, "finished"),
    r("c", 21 * 60, "cancelled"),
    r("n", 14 * 60, "no_show"),
  ];
  const carryOver = [r("prev", 23 * 60, "seated")];
  assert.deepEqual(reservationsDayStats({ reservations, carryOver, nowMin: 19 * 60 }), { waiting: 2, seated: 2, day: 6 });
});
