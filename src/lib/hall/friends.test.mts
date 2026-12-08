import { test } from "node:test";
import assert from "node:assert/strict";
import { friendChipText, friendLine, friendsInHall, seatsText } from "./friends.ts";
import type { HallDayReservation } from "./map.ts";
import type { HallTable } from "./types.ts";

const table = (id: string, code: string, maxGuests: number) => ({ id, code, maxGuests }) as HallTable;
const res = (id: string, guestId: string | null, state: string, tableIds: string[], partySize: number) =>
  ({ id, state, tableIds, partySize, companions: [], guest: guestId ? { id: guestId, name: `Гость ${guestId}` } : null }) as unknown as HallDayReservation;

test("знакомые в зале: только сидящие знакомые, свободные места до максимума", () => {
  const tables = [table("t1", "1", 4), table("t2", "2", 6), table("t3", "3", 2)];
  const occ = [
    res("r1", "g1", "seated", ["t1"], 2),
    res("r2", "g2", "seated", ["t2", "t3"], 5),
    res("r3", "g3", "booked", ["t3"], 2),
    res("r4", "g4", "seated", ["t1"], 6),
    res("self", "g1", "seated", ["t1"], 2),
  ];
  const out = friendsInHall(["g1", "g2", "g3", "g4"], "self", occ, tables);
  assert.deepEqual(out.map((f) => [f.reservationId, f.tables.join(","), f.free]), [
    ["r2", "2,3", 3],
    ["r1", "1", 2],
    ["r4", "1", 0],
  ]);
  assert.deepEqual(friendsInHall([], "self", occ, tables), []);
});

test("строка знакомого: стол и свободные места словами", () => {
  const f = { reservationId: "r", name: "Анна Белова", photoUrl: null, tables: ["VIP-1"], tableIds: ["t"], free: 2 };
  assert.equal(friendLine(f), "Анна Белова · стол VIP-1 · свободно 2 места");
  assert.equal(friendLine({ ...f, free: 0 }), "Анна Белова · стол VIP-1 · мест нет");
  assert.equal(friendLine({ ...f, free: 5, tables: ["2", "3"] }), "Анна Белова · столы 2, 3 · свободно 5 мест");
  assert.equal(friendLine({ ...f, free: 1 }), "Анна Белова · стол VIP-1 · свободно 1 место");
});

test("чип знакомого: имя, стол, места коротко", () => {
  const f = { reservationId: "r", name: "Анна Белова", photoUrl: null, tables: ["VIP-1"], tableIds: ["t"], free: 2 };
  assert.equal(friendChipText(f), "Анна · VIP-1 · 2 места");
  assert.equal(friendChipText({ ...f, free: 0 }), "Анна · VIP-1 · нет мест");
  assert.equal(seatsText(5), "5 мест");
  assert.equal(seatsText(21), "21 место");
});

test("знакомый, который сидит не главным гостем, тоже в зале", () => {
  const sat = { ...res("r1", "g1", "seated", ["t1"], 2), companions: [{ id: "g9", name: "Вера Лис" }] };
  const out = friendsInHall(["g9"], "", [sat], [table("t1", "1", 4)]);
  assert.deepEqual(out.map((f) => [f.reservationId, f.name]), [["r1", "Вера Лис"]]);
});
