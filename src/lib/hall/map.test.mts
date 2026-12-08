import { test } from "node:test";
import assert from "node:assert/strict";
import { dayGuestIds, guestBriefLines, guestVisitsText, hallGuestStatus, keepGuestExtras, mapGuestHit, mapHallDay, sameHallDay, withGuestExtras } from "./map.ts";

const guest = (stats: Record<string, number>, phone: string | null = null) => ({
  id: "g1", name: "Анна", phone,
  flags: { regular: false, faceId: false, birthdayToday: false, rulesAck: true },
  stats: { visits: 0, late: 0, avgLate: 0, noshow: 0, cancel: 0, lastVisit: null, ...stats },
  note: null, prefs: [], cars: [],
});
const reservation = (startsAt: string, g: unknown, extra: Record<string, unknown> = {}) => ({
  id: "r1", revision: 3, tableIds: ["t1"], guestId: "g1", startsAt, durationMin: 120, partySize: 2,
  state: "booked", confirmed: true, arrivedAt: null, finishedAt: null, channel: "call",
  wishes: null, wants: {}, cars: [], hookah: null, rulesAck: false, deposit: null, createdAt: startsAt,
  guest: g, ...extra,
});
const day = (reservations: unknown[], canSeeDetails = true) => ({
  venueId: "v1", now: "2026-11-28T18:00:00Z", businessDate: "2026-11-28", timezone: "Europe/Moscow", dayStartHour: 9,
  halls: [{ id: "h", name: "Зал", sortOrder: 0 }],
  tables: [{ id: "t1", hallId: "h", code: "1", name: "Стол 1", comfortGuests: 4, maxGuests: 4, seatingNote: null, description: null, console: null,
    isVip: false, vipHourPrice: null, sortOrder: 0, closedOn: null, closedToday: false, archived: false }],
  reservations, canManage: true, canCancel: false, canSeeDetails,
});

test("maps after-midnight start to minutes > 1440", () => {
  // 01:30 МСК 29.11 = 22:30 UTC 28.11, рабочая дата 28.11
  const out = mapHallDay(day([reservation("2026-11-28T22:30:00Z", guest({}))]));
  assert.equal(out.reservations[0].startMin, 1530);
  assert.equal(out.nowMin, 21 * 60);
  // Чьё заведение — экран сверяет со своим (сменили в другой вкладке).
  assert.equal(out.venueId, "v1");
});

test("oftenLate: 30% of visits, and only with at least 3 visits", () => {
  const at = (v: number, l: number) =>
    mapHallDay(day([reservation("2026-11-28T17:00:00Z", guest({ visits: v, late: l }))])).reservations[0].guest!.flags.oftenLate;
  assert.equal(at(10, 3), true);
  assert.equal(at(10, 2), false);
  assert.equal(at(0, 0), false);
  assert.equal(at(1, 1), false); // одно опоздание из одного визита — ещё не привычка
  assert.equal(at(2, 2), false);
  assert.equal(at(3, 1), true);
  assert.equal(at(5, 0), false);
});

test("oftenLate in guest search hits follows the same rule", () => {
  const hit = (v: number, l: number) => mapGuestHit({ id: "g", name: "Игорь", stats: { visits: v, late: l } }, true)!.flags.oftenLate;
  assert.equal(hit(1, 1), false);
  assert.equal(hit(3, 1), true);
  assert.equal(hit(5, 0), false);
});

test("phone hidden without details right", () => {
  const raw = (d: boolean) => day([reservation("2026-11-28T17:00:00Z", guest({}, "+79990001122"))], d);
  assert.equal(mapHallDay(raw(false)).reservations[0].guest!.phone, null);
  assert.equal(mapHallDay(raw(true)).reservations[0].guest!.phone, "+79990001122");
});

test("archived table kept and flagged", () => {
  const raw = day([]);
  raw.tables.push({ ...raw.tables[0], id: "t2", archived: true });
  const out = mapHallDay(raw);
  assert.deepEqual(out.tables.map((t) => [t.id, t.archived]), [["t1", false], ["t2", true]]);
});

test("incomplete response throws", () => {
  const raw = { ...day([]), timezone: undefined };
  assert.throws(() => mapHallDay(raw), /неполный ответ/);
});

test("guest hit for a booking: phone presence, rules, cars only with details, favourite tables", () => {
  const raw = { id: "g", name: "Игорь", phone: "+79161112233", hasPhone: true, rulesAckAt: "2026-11-20T10:00:00Z", cars: ["А123ВС77"], favTables: ["t3", "t1"] };
  const full = mapGuestHit(raw, true)!;
  assert.equal(full.hasPhone, true);
  assert.equal(full.rulesAckAt, "2026-11-20T10:00:00Z");
  assert.deepEqual(full.cars, ["А123ВС77"]);
  assert.deepEqual(full.favTableIds, ["t3", "t1"]);
  const limited = mapGuestHit(raw, false)!;
  assert.equal(limited.phone, null);
  assert.equal(limited.hasPhone, true);
  assert.deepEqual(limited.cars, []);
  assert.equal(mapGuestHit({ id: "n", name: "Новый" }, true)!.hasPhone, false);
});

test("hall day guest card: grouped preferences, group, favourite tables; details only with the right", () => {
  const g = {
    ...guest({ visits: 4 }, "+79990001122"),
    note: "Любит тишину",
    group: "Постоянные", discount: 10, favTables: ["t1"], cars: ["А123ВС77"],
    prefs: [
      { kind: "personality", values: ["Спокойный", " "] },
      { kind: "alcohol", values: ["Белое сухое"] },
      { kind: "unknown", values: ["x"] },
      { kind: "hobbies", values: [] },
    ],
  };
  const full = mapHallDay(day([reservation("2026-11-28T17:00:00Z", g)])).reservations[0].guest!;
  assert.deepEqual(full.prefs, [
    { kind: "personality", values: ["Спокойный"] },
    { kind: "alcohol", values: ["Белое сухое"] },
  ]);
  assert.equal(full.group, "Постоянные");
  assert.equal(full.discount, 10);
  assert.deepEqual(full.favTableIds, ["t1"]);
  assert.deepEqual(full.cars, ["А123ВС77"]);
  const limited = mapHallDay(day([reservation("2026-11-28T17:00:00Z", g)], false)).reservations[0].guest!;
  assert.deepEqual(limited.prefs, []);
  assert.equal(limited.note, null);
  assert.deepEqual(limited.cars, []);
  assert.equal(limited.group, "Постоянные");
  assert.deepEqual(limited.favTableIds, ["t1"]);
});

test("hall day stints: table occupancy rows in day minutes, overstay and table since from the server", () => {
  const raw = day([reservation("2026-11-28T16:00:00Z", guest({}), {
    state: "seated", arrivedAt: "2026-11-28T15:40:00Z",
    stints: [
      { tableId: "t2", from: "2026-11-28T15:40:00Z", to: "2026-11-28T17:00:00Z", current: false, overstay: false },
      { tableId: "t1", from: "2026-11-28T17:00:00Z", to: "2026-11-28T18:00:00Z", current: true, overstay: true },
      { tableId: "t9", from: null, to: "2026-11-28T18:00:00Z", current: true },
    ],
    tableSince: { t1: "2026-11-28T17:00:00Z", t3: null },
  })]);
  const r = mapHallDay(raw).reservations[0];
  assert.deepEqual(r.stints, [
    { tableId: "t2", fromMin: 18 * 60 + 40, toMin: 20 * 60, current: false, overstay: false },
    { tableId: "t1", fromMin: 20 * 60, toMin: 21 * 60, current: true, overstay: true },
  ]);
  assert.deepEqual(r.tableSinceMin, { t1: 20 * 60, t3: null });
  const bare = mapHallDay(day([reservation("2026-11-28T16:00:00Z", guest({}))])).reservations[0];
  assert.equal(bare.stints, undefined);
  assert.equal(bare.tableSinceMin, undefined);
});

test("carryOver: yesterday's open seating is mapped apart from the day, with its business date", () => {
  const seated = reservation("2026-11-27T19:00:00Z", guest({}), {
    id: "c1", state: "seated", arrivedAt: "2026-11-27T19:05:00Z", businessDate: "2026-11-27",
    stints: [{ tableId: "t1", from: "2026-11-27T19:05:00Z", to: "2026-11-28T18:00:00Z", current: true, overstay: true }],
  });
  const out = mapHallDay({ ...day([]), carryOver: [seated] });
  assert.equal(out.reservations.length, 0);
  assert.equal(out.carryOver.length, 1);
  const c = out.carryOver[0];
  assert.equal(c.carriedFrom, "2026-11-27");
  assert.equal(c.arrivedMin, 22 * 60 + 5 - 1440); // 22:05 вчера — минуты сегодняшнего дня
  assert.deepEqual(c.stints?.[0], { tableId: "t1", fromMin: -115, toMin: 21 * 60, current: true, overstay: true });
  // Брони дня — без carriedFrom; без массива в ответе — пусто.
  assert.equal(mapHallDay(day([reservation("2026-11-28T17:00:00Z", guest({}))])).reservations[0].carriedFrom, undefined);
  assert.deepEqual(mapHallDay(day([])).carryOver, []);
});

test("dayOccupancy: the day's bookings plus seatings carried over from past days — one input for every table check", async () => {
  const { dayOccupancy } = await import("./map.ts");
  const { rankTables } = await import("./booking.ts");
  const carried = reservation("2026-11-27T19:00:00Z", guest({}), {
    id: "c1", state: "seated", arrivedAt: "2026-11-27T19:05:00Z", businessDate: "2026-11-27",
    stints: [{ tableId: "t1", from: "2026-11-27T19:05:00Z", to: "2026-11-28T18:00:00Z", current: true, overstay: true }],
  });
  const d = mapHallDay({ ...day([]), carryOver: [carried] });
  assert.deepEqual(dayOccupancy(d).map((r) => r.id), ["c1"]);
  assert.equal(dayOccupancy(mapHallDay(day([]))).length, 0);
  // Шаг «Стол» новой брони и «Изменить»: стол, где ещё сидят вчерашние гости, сейчас не свободен.
  const q = { startMin: d.nowMin, durationMin: 60, partySize: 2, console: false, vip: false, nowMin: d.nowMin };
  const free = (rs: typeof d.reservations) => rankTables(d.tables, rs, q, []).fit.map((x) => x.table.id);
  assert.deepEqual(free(d.reservations), ["t1"]);
  assert.deepEqual(free(dayOccupancy(d)), []);
});

test("sameHallDay: only «now» is ignored; carry-over, unclosed, clock count", () => {
  const base = { ...day([reservation("2026-11-28T17:00:00Z", guest({}))]), carryOver: [reservation("2026-11-27T17:00:00Z", null, { id: "old", state: "seated", arrivedAt: "2026-11-27T17:00:00Z", businessDate: "2026-11-27" })], unclosed: { count: 1, firstDate: "2026-11-27" } };
  const a = mapHallDay(base);
  // Следующее чтение через минуту — тот же день: экран не перерисовывается.
  assert.equal(sameHallDay(a, mapHallDay({ ...base, now: "2026-11-28T18:01:00Z" })), true);
  // Вчерашний стол закрыли с другого устройства: carryOver и «не закрыто» пустеют.
  assert.equal(sameHallDay(a, mapHallDay({ ...base, carryOver: [], unclosed: null })), false);
  assert.equal(sameHallDay(a, mapHallDay({ ...base, unclosed: { count: 2, firstDate: "2026-11-27" } })), false);
  assert.equal(sameHallDay(a, mapHallDay({ ...base, dayStartHour: 10 })), false);
  assert.equal(sameHallDay(a, mapHallDay({ ...base, timezone: "Europe/Samara" })), false);
});

test("фото и прошлый визит гостей дня: один список гостей, склейка по id", () => {
  const g = (id: string, name: string) => ({ ...guest({}), id, name });
  const at = "2026-11-28T17:00:00Z";
  const d = mapHallDay(day([
    reservation(at, g("g1", "Марина"), { id: "r1", guestId: "g1" }),
    reservation(at, g("g1", "Марина"), { id: "r2", guestId: "g1" }),
    reservation(at, null, { id: "r3", guestId: null }),
    reservation(at, g("g2", "Олег"), { id: "r4", guestId: "g2" }),
  ]));
  assert.deepEqual(dayGuestIds(d), ["g1", "g2"]);
  const next = withGuestExtras(d, new Map([["g1", { photoUrl: "/api/media?x", lastVisit: "2026-11-20", usualTime: "обычно пт", friendIds: ["g2"] }]]));
  assert.equal(next.reservations[0].guest?.photoUrl, "/api/media?x");
  assert.equal(next.reservations[1].guest?.lastVisit, "2026-11-20");
  assert.deepEqual(next.reservations[1].guest?.friendIds, ["g2"]);
  assert.equal(next.reservations[0].guest?.usualTime, "обычно пт");
  assert.deepEqual(next.reservations[3].guest?.friendIds, []);
  assert.equal(next.reservations[2].guest, null);
  assert.equal(next.reservations[3].guest?.photoUrl, null);
  assert.equal(next.reservations[3].guest?.lastVisit, null);
  assert.equal(withGuestExtras(d, new Map()), d);
});

test("guestVisitsText: визиты по резервам, «новый гость» только если нигде не бывал", () => {
  assert.equal(guestVisitsText({ visits: 3, isNew: false }), "3\u00a0визита");
  assert.equal(guestVisitsText({ visits: 0, isNew: true }), "новый гость");
  // Резервов нет, но был по чеку Quick Resto или в Notion — не «новый».
  assert.equal(guestVisitsText({ visits: 0, isNew: false }), "бывал у нас");
});

test("кальян: «передан» приходит из базы; в старом ответе его нет — не передан", () => {
  const h = (hookah: unknown) => mapHallDay(day([reservation("2026-11-28T17:00:00Z", guest({}), { hookah })])).reservations[0].hookah;
  assert.deepEqual(h({ prepare: true, mix: "крепкий", handed: true }), { prepare: true, mix: "крепкий", handed: true });
  assert.deepEqual(h({ prepare: true, mix: null }), { prepare: true, mix: null, handed: false });
  assert.equal(h(null), null);
});

test("статус гостя: из ответа базы, незнакомый или без статуса — null", () => {
  const hit = (status: unknown) => mapGuestHit({ id: "g", name: "Игорь", stats: { visits: 2, status } }, true)!.stats.status;
  assert.equal(hit("cooling"), "cooling");
  assert.equal(hit("gone"), null);
  assert.equal(hit(undefined), null);
});

test("hallGuestStatus: без «Активного» и «Разового», рядом с подписью о визитах — и без «Нового»", () => {
  assert.equal(hallGuestStatus({ status: "active" }), null);
  assert.equal(hallGuestStatus({ status: "one_time" }), null);
  assert.equal(hallGuestStatus({ status: null }), null);
  assert.equal(hallGuestStatus({ status: "lost" }), "lost");
  assert.equal(hallGuestStatus({ status: "new" }), "new");
  assert.equal(hallGuestStatus({ status: "new" }, true), null);
  assert.equal(hallGuestStatus({ status: "returned" }, true), "returned");
});

test("выжимка портрета: из статистики гостя, пустая или кривая — null", () => {
  const hit = (brief: unknown) => mapGuestHit({ id: "g", name: "Игорь", stats: { visits: 2, brief } }, false)!.stats.brief;
  assert.deepEqual(hit({ items: ["Кальян / Классика", " ", 5, "Молочный улун"], loves: ["Чай"], table: "5" }), {
    items: ["Кальян / Классика", "Молочный улун"], loves: ["Чай"],
  });
  // Без права на подробности выжимка та же: позиции и столы видит каждый, кто видит гостя.
  assert.equal(hit({ items: ["a", "b", "c", "d"], loves: [], table: "5" })!.items.length, 3);
  // Стол из выжимки экран не берёт (498): любимые столы — только из favTables.
  assert.equal(hit({ items: [], loves: [], table: "V1" }), null);
  assert.equal(hit(null), null);
  assert.equal(hit(undefined), null);
  assert.equal(hit("мусор"), null);
  assert.equal(hit([]), null);
});

test("guestBriefLines: favourite tables come from the favourites list, each fact is its own line", () => {
  const brief = { items: ["Кальян / Классика", "Молочный улун"], loves: ["Чай"] };
  assert.deepEqual(guestBriefLines(brief, ["5"]), ["Любимый стол 5", "Обычно: Кальян / Классика, Молочный улун"]);
  assert.deepEqual(guestBriefLines(brief, ["5", "V1"]), ["Любимые столы 5, V1", "Обычно: Кальян / Классика, Молочный улун"]);
  assert.deepEqual(guestBriefLines({ items: ["Морс"], loves: [] }), ["Обычно: Морс"]);
  // Портрета нет, а любимые столы есть (по резервам) — строка всё равно нужна.
  assert.deepEqual(guestBriefLines(null, ["V1"]), ["Любимый стол V1"]);
  // Только категории — без «Обычно»: категории видны в карточке гостя.
  assert.deepEqual(guestBriefLines({ items: [], loves: ["Чай"] }), []);
  assert.deepEqual(guestBriefLines(undefined), []);
});

test("keepGuestExtras: фоновая копия дня без фото не стирает уже загруженные", () => {
  const day2 = mapHallDay(day([reservation("2026-11-28T17:00:00Z", guest({}))]));
  const full = withGuestExtras(day2, new Map([[day2.reservations[0]!.guest!.id, { photoUrl: "/p", lastVisit: null, usualTime: "19:00", friendIds: ["x"] }]]));
  assert.equal(keepGuestExtras(full, day2).reservations[0]!.guest!.photoUrl, "/p");
  assert.equal(keepGuestExtras(undefined, day2), day2);
});
