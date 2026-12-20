import { test } from "node:test";
import assert from "node:assert/strict";

import { repeatedSeat } from "./repeated-seat.ts";

const anna = { id: "g1", name: "Анна" };

test("повтор посадки: число гостей и гость — из базы, не из поправленного окна", () => {
  assert.deepEqual(repeatedSeat({ partySize: 2, guestId: "g1" }, 5, anna), { party: 2, guest: anna });
  assert.deepEqual(repeatedSeat({ partySize: 2, guestId: null }, 5, anna), { party: 2, guest: null }, "посадили без гостя");
  assert.deepEqual(repeatedSeat({ partySize: 3, guestId: "g2" }, 3, anna), { party: 3, guest: null }, "в базе другой гость");
  assert.deepEqual(repeatedSeat({}, 4, anna), { party: 4, guest: anna }, "старый сервер без полей — как в окне");
});
