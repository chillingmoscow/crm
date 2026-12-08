import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addPerson, draftChangesFor, leaveOptions, parseLeave, removePerson, seatedEditInput, seatedPeople, type SeatedEditSource,
} from "./seated-edit.ts";
import type { GuestHit } from "./map.ts";

const sitting = (over: Partial<SeatedEditSource> = {}): SeatedEditSource => ({
  startMin: 19 * 60, durationMin: 180, partySize: 2, guest: { id: "g1", name: "Анна" }, companions: [], channel: "call", wishes: null, ...over,
});
const now = 20 * 60 + 5;
const picked = (id: string) => ({ kind: "existing" as const, guest: { id } as GuestHit });
const fresh = (name: string) => ({ kind: "new" as const, name, contactKind: "phone" as const, contact: "" });
const input = (r: SeatedEditSource, c: Parameters<typeof seatedEditInput>[1]) => seatedEditInput(r, c).update;

test("nothing touched, or touched back to the same values — nothing to save", () => {
  assert.deepEqual(input(sitting(), {}), {});
  assert.deepEqual(
    input(sitting({ wishes: "торт" }), { party: 2, endMin: 22 * 60, added: [picked("g1")], wishes: " торт " }),
    {},
  );
});

test("only what the person changed is sent", () => {
  assert.deepEqual(input(sitting(), { party: 4 }), { partySize: 4 });
  assert.deepEqual(input(sitting(), { removed: ["g1"], added: [picked("g2")] }), { guest: { id: "g2" } });
  assert.deepEqual(input(sitting(), { wishes: "  без кальяна " }), { wishes: "без кальяна" });
  assert.deepEqual(input(sitting({ wishes: "торт" }), { wishes: "  " }), { wishes: null });
});

test("leaving earlier or later changes the duration, the start stays", () => {
  assert.deepEqual(input(sitting(), { endMin: 21 * 60 }), { durationMin: 120 });
  assert.deepEqual(input(sitting(), { endMin: 23 * 60 + 30 }), { durationMin: 270 });
});

const two = () => sitting({ companions: [{ id: "g2", name: "Борис" }, { id: "g3", name: "Вера" }] });
const changed = (r: SeatedEditSource, c: Parameters<typeof seatedEditInput>[1]) => seatedEditInput(r, c);

test("the list is the main guest and everyone with them, until the person touches it", () => {
  assert.deepEqual(seatedPeople(two(), {}).map((p) => (p.kind === "existing" ? p.guest.id : p.name)), ["g1", "g2", "g3"]);
  assert.deepEqual(seatedPeople(sitting({ guest: null }), {}), []);
  assert.equal(changed(two(), {}).companions, null);
  assert.equal(changed(two(), {}).ok, true);
});

const ids = (r: SeatedEditSource, c: Parameters<typeof seatedPeople>[1]) =>
  seatedPeople(r, c).map((p) => (p.kind === "existing" ? p.guest.id : p.name));

test("adding a second guest changes only the list, not the main guest or the count", () => {
  const r = sitting();
  const out = changed(r, addPerson({}, picked("g2")));
  assert.deepEqual(out.update, {});
  assert.deepEqual(out.companions, [{ id: "g2" }]);
  // Новый гость, которого ещё набирают в поиске, тоже сохранится.
  assert.deepEqual(changed(r, { adding: fresh("Глеб") }).companions, [{ name: "Глеб", contactKind: null, contact: null }]);
  assert.equal(changed(r, { adding: fresh(" ") }).ok, false);
  // Уже в списке — второй раз не пишется.
  assert.equal(changed(two(), { adding: picked("g2") }).companions, null);
});

test("removing a companion sends the shorter list", () => {
  const out = changed(two(), removePerson(two(), {}, 1));
  assert.deepEqual(out.update, {});
  assert.deepEqual(out.companions, [{ id: "g3" }]);
  // Убрали и вернули — сохранять нечего.
  assert.equal(changed(two(), addPerson(removePerson(two(), {}, 1), picked("g2"))).companions, null);
});

test("removing the main guest makes the next one main", () => {
  const out = changed(two(), removePerson(two(), {}, 0));
  assert.deepEqual(out.update, { guest: { id: "g2" } });
  // Базу это уже делает сама: из списка уходит только новый главный.
  assert.equal(out.companions, null);
});

test("someone else's changes made while the form was open are kept", () => {
  const c = removePerson(two(), {}, 1); // убрали Бориса
  const later = sitting({ companions: [{ id: "g2", name: "Борис" }, { id: "g3", name: "Вера" }, { id: "g4", name: "Глеб" }] });
  assert.deepEqual(changed(later, c).companions, [{ id: "g3" }, { id: "g4" }]);
  // И чужую смену главного правка списка не откатывает.
  const swapped = sitting({ guest: { id: "g9", name: "Яна" } });
  assert.deepEqual(changed(swapped, addPerson({}, picked("g2"))).update, {});
});

test("a new guest being typed can be removed before saving", () => {
  const c = { adding: fresh("Глеб") };
  assert.deepEqual(ids(sitting(), c), ["g1", "Глеб"]);
  assert.deepEqual(ids(sitting(), removePerson(sitting(), c, 1)), ["g1"]);
});

test("removing everyone: allowed for a walk-in, not for a reservation", () => {
  const walkIn = sitting({ channel: "walk_in" });
  assert.deepEqual(changed(walkIn, removePerson(walkIn, {}, 0)).update, { guest: null });
  assert.equal(changed(walkIn, removePerson(walkIn, {}, 0)).ok, true);
  assert.equal(changed(sitting(), removePerson(sitting(), {}, 0)).ok, false);
  assert.equal(changed(sitting({ guest: null, channel: "walk_in" }), {}).ok, true);
});

test("a draft saved by the previous build keeps the chosen guest", () => {
  const old = { guest: picked("g2"), party: 3 } as Parameters<typeof draftChangesFor>[1];
  assert.deepEqual(changed(sitting(), draftChangesFor(sitting(), old)).update, { partySize: 3, guest: { id: "g2" } });
  const typed = { guest: fresh("Глеб") } as Parameters<typeof draftChangesFor>[1];
  assert.deepEqual(ids(sitting(), draftChangesFor(sitting(), typed)), ["Глеб"]);
  assert.deepEqual(draftChangesFor(sitting(), { party: 3 }), { party: 3 });
});

test("leave times: half hours after now, not shorter than half an hour, up to 15 hours", () => {
  const options = leaveOptions(sitting(), now);
  assert.equal(options[0].value, 20 * 60 + 30);
  assert.equal(options[0].label, "20:30");
  assert.equal(options.at(-1)!.value, 19 * 60 + 900);
  // Только что сели в 20:05 — раньше 20:35 не уйти (полчаса), ближайший получас 21:00.
  assert.equal(leaveOptions(sitting({ startMin: now }), now)[0].value, 21 * 60);
});

test("the current end stays in the list even when it is off the half-hour grid or already passed", () => {
  const odd = leaveOptions(sitting({ startMin: 19 * 60 + 1 }), now);
  assert.ok(odd.some((o) => o.value === 22 * 60 + 1));
  assert.deepEqual([...odd].sort((a, b) => a.value - b.value), odd);
  const over = leaveOptions(sitting({ durationMin: 30 }), now);
  assert.equal(over[0].value, 19 * 60 + 30);
});

test("a typed leave time: after now, within the limits; past midnight belongs to this working day", () => {
  assert.equal(parseLeave("2145", sitting(), now, 9), 21 * 60 + 45);
  assert.equal(parseLeave("0030", sitting(), now, 9), 24 * 60 + 30);
  assert.equal(parseLeave("2000", sitting(), now, 9), null); // уже прошло
  assert.equal(parseLeave("2010", sitting({ startMin: now }), now, 9), null); // меньше получаса
  assert.equal(parseLeave("вечер", sitting(), now, 9), null);
});
