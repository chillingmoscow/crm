import assert from "node:assert/strict";
import test from "node:test";

import { capacityText, tableFit } from "./capacity.ts";

test("tableFit: comfort, crowded, over", () => {
  const t = { comfortGuests: 6, maxGuests: 10 };
  assert.equal(tableFit(t, 4), "sized");
  assert.equal(tableFit(t, 6), "sized");
  assert.equal(tableFit(t, 7), "crowded");
  assert.equal(tableFit(t, 10), "crowded");
  assert.equal(tableFit(t, 11), "over");
});

test("tableFit: one guest at a big table is allowed but roomy", () => {
  assert.equal(tableFit({ comfortGuests: 6, maxGuests: 10 }, 1), "roomy");
  assert.equal(tableFit({ comfortGuests: 6, maxGuests: 10 }, 3), "roomy");
  // Небольшой стол не бывает «большим»: одному за столом на троих нормально.
  assert.equal(tableFit({ comfortGuests: 3, maxGuests: 4 }, 1), "sized");
  assert.equal(tableFit({ comfortGuests: 2, maxGuests: 2 }, 1), "sized");
});

test("capacityText", () => {
  assert.equal(capacityText({ comfortGuests: 3, maxGuests: 4 }), "3 · до 4");
  assert.equal(capacityText({ comfortGuests: 2, maxGuests: 2 }), "2");
});
