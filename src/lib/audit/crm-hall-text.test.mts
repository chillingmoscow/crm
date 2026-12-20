import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { categoriesToLikePatterns } from "./action-categories.ts";
import { CRM_HALL_AUDIT_CODES, reservationPhrase as rawPhrase, venueHallPhrase, venueTablePhrase } from "./crm-hall-text.ts";
import { auditModuleOf } from "./modules.ts";

const root = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

test("у каждого кода «Зала» из базы и действий есть фраза", () => {
  // Команда броней пишет 'crm.reservation.'||verb — глаголы берём из её case.
  const sql = read("supabase/migrations/432_hall_reservations.sql");
  const verbCase = /verb:=case p_action([\s\S]*?end);/.exec(sql)?.[1] ?? "";
  const sqlVerbs = [...verbCase.matchAll(/then '([a-z_]+)'/g)].map((m) => m[1]);
  const fallback = /else '([a-z_]+)' end/.exec(verbCase)?.[1];
  assert.ok(sqlVerbs.length >= 8 && fallback, "case глаголов в 432 не найден");
  const fromSql = [...new Set([...sqlVerbs, fallback!])].map((v) => `crm.reservation.${v}`);
  // Пропуск на парковку (445): 'crm.reservation.'||case when p_ordered then '…' else '…' end.
  const pass = read("supabase/migrations/445_reservation_parking_pass.sql");
  const passVerbs = [...(/'crm\.reservation\.'\|\|case when p_ordered then '([a-z_]+)' else '([a-z_]+)' end/.exec(pass) ?? [])].slice(1);
  assert.equal(passVerbs.length, 2, "глаголы пропуска в 445 не найдены");
  fromSql.push(...passVerbs.map((v) => `crm.reservation.${v}`));
  const actions = read("src/app/(dashboard)/org/venues/[venueId]/table-actions.ts");
  const fromActions = [...actions.matchAll(/"(crm\.venue_table\.[a-z_]+)"/g)].map((m) => m[1]);
  assert.ok(fromActions.length > 0);
  const halls = read("src/app/(dashboard)/org/venues/[venueId]/hall-actions.ts");
  const fromHalls = [...halls.matchAll(/"(crm\.venue_hall\.[a-z_]+)"/g)].map((m) => m[1]);
  assert.ok(fromHalls.length >= 4, "залы не пишут журнал");
  for (const code of [...fromSql, ...fromActions, ...fromHalls]) {
    assert.ok(CRM_HALL_AUDIT_CODES.includes(code), `нет фразы для ${code}`);
  }
});

test("коды «Зала»: брони — в разделе «Гости», столы и залы — в «Организации»; все — в фильтре действий", () => {
  const patterns = Object.fromEntries(
    ["created", "changed", "deleted", "restored", "moved"].map((c) => [c, categoriesToLikePatterns([c])]),
  );
  const like = (pattern: string, code: string) =>
    new RegExp(`^${pattern.split("").map((ch) => (ch === "*" ? ".*" : ch === "_" ? "." : ch.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))).join("")}$`).test(code);
  for (const code of CRM_HALL_AUDIT_CODES) {
    assert.equal(auditModuleOf(code), code.startsWith("crm.reservation.") ? "guests" : "org", code);
    assert.ok(Object.values(patterns).some((list) => list.some((p) => like(p, code))), `${code} не попадает ни в одну категорию`);
  }
});

// Суммы форматирует Intl с неразрывными пробелами — в ожиданиях пишем обычные.
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");
function reservationPhrase(code: string, d: Record<string, unknown>) {
  const p = rawPhrase(code, d);
  return { text: plain(p.text), lines: p.lines.map(plain) };
}

const seatedDetails = { action: "seat", state: "seated", tables: ["4"], after: { late_min: 12 }, guest: "Аня", date: "2026-11-29" };

test("посадка: стол и опоздание; без резерва — без опоздания", () => {
  assert.equal(reservationPhrase("crm.reservation.seated", seatedDetails).text, "посадил(а) гостей за стол 4, опоздание 12 мин");
  assert.equal(reservationPhrase("crm.reservation.seated", { ...seatedDetails, after: { late_min: 0 } }).text, "посадил(а) гостей за стол 4");
  // Опоздание больше 15 минут, хостес выбрала «Пришли вовремя, отмечаю позже».
  assert.equal(
    reservationPhrase("crm.reservation.seated", { ...seatedDetails, after: { late_min: 0 }, onTime: true, lateBy: 27 }).text,
    "посадил(а) гостей за стол 4, пришли вовремя",
  );
  assert.equal(
    reservationPhrase("crm.reservation.seated", { action: "walk_in", walkIn: true, tables: ["4", "5"] }).text,
    "посадил(а) гостей без резерва за столы 4 и 5",
  );
});

test("пересадка сидящих и перенос брони", () => {
  assert.equal(
    reservationPhrase("crm.reservation.moved", { state: "seated", fromCash: true, tables: ["7"], tablesBefore: ["6"] }).text,
    "гости пересажены по кассе со стола 6 за стол 7",
  );
  assert.equal(
    reservationPhrase("crm.reservation.moved", { state: "seated", tables: ["5"], tablesBefore: ["2"] }).text,
    "пересадил(а) гостей со стола 2 за стол 5",
  );
  assert.equal(
    reservationPhrase("crm.reservation.moved", { state: "booked", tables: ["5", "6"], tablesBefore: ["2"] }).text,
    "перенёс(ла) резерв со стола 2 на столы 5 и 6",
  );
  assert.deepEqual(
    reservationPhrase("crm.reservation.moved", { state: "booked", tables: ["8"], tablesBefore: ["V1"], before: { deposit: { final: 3000 } }, after: { deposit: null } }).lines,
    ["Депозит больше не считается: VIP-столов в резерве нет"],
  );
});

test("продление: новое время конца и депозит", () => {
  const after = { duration_min: 240, deposit: { calculated: 6000, final: 6000, reason: null } };
  assert.equal(reservationPhrase("crm.reservation.extended", { end: "23:30", after }).text, "продлил(а) резерв до 23:30, депозит 6 000 ₽");
  assert.equal(reservationPhrase("crm.reservation.extended", { end: "23:30", after: { duration_min: 240 } }).text, "продлил(а) резерв до 23:30");
  const free = reservationPhrase("crm.reservation.extended", { end: "01:00", after: { deposit: { calculated: 12000, final: 0, reason: "Все места заняты" } } });
  assert.equal(free.text, "продлил(а) резерв до 01:00, без депозита");
  assert.deepEqual(free.lines, ["Расчёт 12 000 ₽ · Все места заняты"]);
});

test("правка брони: время было → стало, стол, гости; депозит вручную", () => {
  const p = reservationPhrase("crm.reservation.updated", {
    action: "update", date: "2026-11-29", start: "15:30", end: "16:30",
    was: { date: "2026-11-29", start: "15:00", end: "16:00" },
    tables: ["5"], tablesBefore: ["4"], before: { party_size: 2 }, after: { party_size: 3 },
  });
  assert.equal(p.text, "изменил(а) резерв");
  assert.deepEqual(p.lines, ["Время: 29.11, 15:00–16:00 → 29.11, 15:30–16:30", "Стол: 4 → 5", "Гостей: 2 → 3"]);
  const dep = reservationPhrase("crm.reservation.updated", { action: "deposit", after: { deposit: { calculated: 9000, final: 4000, reason: "Постоянный гость" } } });
  assert.equal(dep.text, "изменил(а) депозит резерва: 4 000 ₽");
  assert.deepEqual(dep.lines, ["Расчёт 9 000 ₽ · Постоянный гость"]);
  const details = reservationPhrase("crm.reservation.updated", { action: "details", fields: ["cars", "rules_ack"], guestPhone: true });
  assert.equal(details.text, "дополнил(а) резерв");
  assert.deepEqual(details.lines, ["Записано: машины, правила заведения, телефон гостя"]);
});

test("создание, закрытие, отмена, неявка, возврат", () => {
  const created = reservationPhrase("crm.reservation.created", {
    date: "2026-11-29", start: "20:00", end: "23:00", tables: ["V1"],
    after: { party_size: 4, deposit: { calculated: 6000, final: 6000, reason: null } },
  });
  assert.equal(created.text, "создал(а) резерв");
  assert.deepEqual(created.lines, ["29.11, 20:00–23:00 · стол V1 · 4 гостя", "Депозит 6 000 ₽"]);
  // Новая бронь без VIP-стола: пустой депозит в «after» — не «депозит снят».
  assert.deepEqual(
    reservationPhrase("crm.reservation.created", { date: "2026-11-29", start: "19:00", end: "21:00", tables: ["4"], before: null, after: { party_size: 2, deposit: null } }).lines,
    ["29.11, 19:00–21:00 · стол 4 · 2 гостя"],
  );
  assert.equal(reservationPhrase("crm.reservation.finished", { tables: ["4"] }).text, "закрыл(а) стол 4");
  assert.deepEqual(
    reservationPhrase("crm.reservation.finished", { tables: ["4"], backdated: true, left: "01:30", date: "2026-11-28" }),
    { text: "закрыл(а) стол 4 задним числом: ушли в 01:30", lines: ["Рабочий день 28.11"] },
  );
  assert.deepEqual(
    reservationPhrase("crm.reservation.finished", { tables: ["4"], backdated: true, auto: true, left: "02:00", date: "2026-11-28" }),
    { text: "стол 4 закрыт автоматически в конце дня: ушли в 02:00 (закрытие заведения)", lines: ["Рабочий день 28.11"] },
  );
  assert.equal(
    reservationPhrase("crm.reservation.finished", { tables: ["4", "5"], backdated: true, auto: true, left: "08:00" }).text,
    "столы 4 и 5 закрыты автоматически в конце дня: ушли в 08:00 (закрытие заведения)",
  );
  assert.deepEqual(reservationPhrase("crm.reservation.cancelled", { reason: "Передумали" }).lines, ["Причина: Передумали"]);
  assert.equal(reservationPhrase("crm.reservation.no_show", {}).text, "отметил(а) неявку по резерву");
  assert.equal(reservationPhrase("crm.reservation.reverted", { reverted: "seat" }).text, "отменил(а) посадку по резерву");
  assert.equal(reservationPhrase("crm.reservation.reverted", { reverted: "finish", tables: ["4"] }).text, "вернул(а) гостей за стол 4");
  assert.equal(reservationPhrase("crm.reservation.reverted", { reverted: "create" }).text, "отменил(а) только что созданный резерв");
  // Возврат отменённой брони и снятие неявки — не «удалил бронь».
  assert.equal(reservationPhrase("crm.reservation.reverted", { reverted: "cancel" }).text, "вернул(а) отменённый резерв");
  assert.equal(reservationPhrase("crm.reservation.reverted", { reverted: "no_show" }).text, "снял(а) отметку о неявке по резерву");
});

test("пропуск на парковку", () => {
  assert.ok(CRM_HALL_AUDIT_CODES.includes("crm.reservation.pass_ordered"));
  assert.ok(CRM_HALL_AUDIT_CODES.includes("crm.reservation.pass_cleared"));
  // Сброс отметки командой резервов (446) — строкой под фразой правки.
  assert.ok(
    reservationPhrase("crm.reservation.updated", {
      action: "details", fields: ["cars", "pass_ordered_at", "pass_ordered_by"],
      before: { cars: 1, pass_ordered_at: "2026-11-30T20:00:00Z" }, after: { cars: 1, pass_ordered_at: null },
    }).lines.includes("Отметка «Пропуск заказан» снята — пропуск нужно заказать заново"),
  );
  assert.deepEqual(
    reservationPhrase("crm.reservation.pass_ordered", { date: "2026-11-29", start: "20:00", end: "23:00", tables: ["4"] }),
    { text: "заказал(а) пропуск на парковку", lines: ["29.11, 20:00–23:00 · стол 4"] },
  );
  assert.equal(reservationPhrase("crm.reservation.pass_cleared", {}).text, "снял(а) отметку о пропуске на парковку");
  assert.deepEqual(reservationPhrase("crm.reservation.pass_cleared", {}).lines, []);
});

test("справочник столов", () => {
  assert.equal(venueTablePhrase("crm.venue_table.created", { code: "4", name: "Диван у бара" }).text, "добавил(а) стол 4 «Диван у бара»");
  assert.equal(venueTablePhrase("crm.venue_table.updated", { code: "4", name: "", closedOn: "2026-11-29" }).text, "закрыл(а) на сегодня стол 4");
  assert.equal(venueTablePhrase("crm.venue_table.updated", { code: "4", name: "", closedOn: null }).text, "снова открыл(а) стол 4");
  assert.deepEqual(venueTablePhrase("crm.venue_table.updated", { code: "4", name: "", closedOn: "2026-11-29", reason: "Протечка" }).lines,
    ["Не используется 29.11", "Причина: Протечка"]);
  assert.equal(venueTablePhrase("crm.venue_table.reordered", { hallId: "h1", count: 6 }).text, "изменил(а) порядок столов в зале");
  assert.equal(venueTablePhrase("crm.venue_table.archived", { code: "V1", name: "VIP" }).text, "переместил(а) в архив стол V1 «VIP»");
});

test("правка брони: только пожелания, кальян или откуда — строка «Изменено»", () => {
  const p = reservationPhrase("crm.reservation.updated", { action: "update", fields: ["channel", "wants", "wishes"], before: {}, after: {} });
  assert.equal(p.text, "изменил(а) резерв");
  assert.deepEqual(p.lines, ["Изменено: пожелания, пожелания к столу, откуда резерв"]);
  // В журнале у машин — только число, сама строка про машины берётся из fields.
  const cars = reservationPhrase("crm.reservation.updated", { action: "details", fields: ["cars"], before: { cars: 0 }, after: { cars: 1 } });
  assert.deepEqual(cars.lines, ["Записано: машины"]);
});

test("порядок столов: один зал или несколько", () => {
  assert.deepEqual(venueTablePhrase("crm.venue_table.reordered", { hallId: "h1", count: 6 }), { text: "изменил(а) порядок столов в зале", lines: ["Столов в зале: 6"] });
  assert.deepEqual(venueTablePhrase("crm.venue_table.reordered", { hallId: null, count: 9 }), { text: "изменил(а) порядок столов в залах", lines: ["Столов: 9"] });
});

test("правка стола: что изменилось", () => {
  const p = venueTablePhrase("crm.venue_table.updated", { code: "4А", name: "Угловой", fields: ["code", "min_guests", "max_guests", "is_vip"], codeBefore: "4" });
  assert.equal(p.text, "изменил(а) стол 4А «Угловой»");
  assert.deepEqual(p.lines, ["Изменено: номер, вместимость, VIP-комната", "Номер: 4 → 4А"]);
});

test("залы", () => {
  assert.equal(venueHallPhrase("crm.venue_hall.created", { name: "Веранда" }).text, "добавил(а) зал «Веранда»");
  assert.equal(venueHallPhrase("crm.venue_hall.renamed", { from: "Зал 1", name: "Основной" }).text, "переименовал(а) зал «Зал 1» в «Основной»");
  assert.equal(venueHallPhrase("crm.venue_hall.deleted", { name: "Веранда" }).text, "удалил(а) зал «Веранда»");
  assert.deepEqual(venueHallPhrase("crm.venue_hall.layout_updated", { name: "Основной", objects: 12 }).lines, ["Объектов на схеме: 12"]);
});

test("залы: заведение и аккаунт известны до записи — строка журнала не пропускается", () => {
  // Действия залов — server actions с Supabase, без моков их не вызвать; проверяем форму:
  // в каждом изменяющем действии scope разрешается до записи, а журнал пишется без условия.
  const src = read("src/app/(dashboard)/org/venues/[venueId]/hall-actions.ts");
  assert.ok(!/if \(scope\)/.test(src), "журнал залов пишется только при найденном scope");
  const fns = src.split(/(?=export async function )/).filter((f) => /\.(insert|update|delete|upsert)\(/.test(f));
  assert.equal(fns.length, 4, "создание, переименование, удаление, схема");
  for (const fn of fns) {
    const name = /export async function (\w+)/.exec(fn)?.[1];
    const scopeAt = fn.search(/Scope\(db,/);
    const writeAt = fn.search(/\.(insert|update|delete|upsert)\(/);
    assert.ok(scopeAt >= 0 && scopeAt < writeAt, `${name}: scope до записи`);
    assert.ok(/if \(!scope\) return/.test(fn), `${name}: отказ без scope`);
    assert.ok(fn.indexOf("writeAuditEvent") > writeAt, `${name}: журнал после записи`);
  }
});

test("условия мероприятия: предоплата было → стало, депозит мероприятия", () => {
  const p = reservationPhrase("crm.reservation.updated", {
    action: "terms", fields: ["event_terms"],
    before: { event_terms: { prepayment: 0 } },
    after: { event_terms: { prepayment: 10000, deposit: 30000 } },
  });
  assert.ok(p.lines.includes("Предоплата: 0 ₽ → 10 000 ₽"), p.lines.join(" | "));
  assert.ok(p.lines.includes("Депозит мероприятия: 30 000 ₽"), p.lines.join(" | "));
  assert.equal(p.text, "изменил(а) условия мероприятия");
  const note = reservationPhrase("crm.reservation.updated", {
    action: "terms", fields: ["event_terms"],
    before: { event_terms: { note: "Банкет", deposit: 30000 } },
    after: { event_terms: { note: null, deposit: 30000 } },
  });
  assert.deepEqual(note.lines, ["Комментарий к условиям: Банкет → —"]);
  // Предоплату очистили; поле, которого раньше не было, — без стрелки.
  const cleared = reservationPhrase("crm.reservation.updated", {
    action: "terms", fields: ["event_terms"],
    before: { event_terms: { prepayment: 5000 } },
    after: { event_terms: { prepayment: null, note: "Свой торт" } },
  });
  assert.deepEqual(cleared.lines, ["Предоплата: 5 000 ₽ → —", "Комментарий к условиям: Свой торт"]);
});

test("удаление резерва: гость, день, часы и столы — строкой под фразой", () => {
  const p = reservationPhrase("crm.reservation.deleted", { guest: "Анастасия", date: "2026-12-01", start: "19:30", end: "22:30", tables: ["8"] });
  assert.equal(p.text, "удалил(а) резерв");
  assert.deepEqual(p.lines, ["Анастасия · 1 декабря, 19:30–22:30 · стол 8"]);
  assert.ok(CRM_HALL_AUDIT_CODES.includes("crm.reservation.deleted"));
  assert.deepEqual(
    reservationPhrase("crm.reservation.deleted", { guest: "Анастасия", date: "2026-12-01", start: "19:30", end: "22:30", tables: ["8", "9"], notes: 2, guestDeleted: true }).lines,
    ["Анастасия · 1 декабря, 19:30–22:30 · столы 8 и 9", "Удалены заметки к резерву: 2", "Удалён и гость — его создал этот резерв"],
  );
  // Причина (497) — отдельной строкой; у записей до 497 её нет.
  assert.deepEqual(
    reservationPhrase("crm.reservation.deleted", { guest: "Анастасия", date: "2026-12-01", start: "19:30", end: "22:30", tables: ["8"], reason: "Записали дважды" }).lines,
    ["Анастасия · 1 декабря, 19:30–22:30 · стол 8", "Причина: Записали дважды"],
  );
  for (const file of ["484_reservation_delete.sql", "497_reservation_delete_reason.sql"]) {
    assert.ok(read(`supabase/migrations/${file}`).includes("'crm.reservation.deleted'"), `${file} не пишет crm.reservation.deleted`);
  }
});

test("разбор забытого резерва по кассе и исправление", () => {
  const d = { guest: "Анастасия", date: "2026-12-01", start: "19:00", tables: ["8"], arrived: "19:10", left: "21:00" };
  assert.deepEqual(reservationPhrase("crm.reservation.cash_came", d), {
    text: "резерв закрыт по кассе: гости пришли",
    lines: ["Рабочий день 01.12", "Стол 8, с 19:10 до 21:00"],
  });
  assert.deepEqual(reservationPhrase("crm.reservation.cash_absent", d), {
    text: "резерв закрыт по кассе: гости не пришли (в неявки гостя не идёт)",
    lines: ["Рабочий день 01.12"],
  });
  assert.equal(reservationPhrase("crm.reservation.corrected", { ...d, came: false }).text, "исправил(а): гости не приходили");
  assert.deepEqual(reservationPhrase("crm.reservation.corrected", { ...d, came: true }), {
    text: "исправил(а): гости приходили",
    lines: ["Рабочий день 01.12", "Стол 8, с 19:10 до 21:00"],
  });
  for (const code of ["cash_came", "cash_absent", "corrected"]) {
    assert.ok(CRM_HALL_AUDIT_CODES.includes(`crm.reservation.${code}`));
    assert.ok(read("supabase/migrations/504_hall_forgotten_by_cash.sql").includes(`'crm.reservation.${code}'`));
  }
});

test("касса ведёт столы сама (512) — фразы без «посадил(а)»: пользователя у записи нет", () => {
  const text = (code: string, d: Record<string, unknown>) =>
    reservationPhrase(`crm.reservation.${code}`, { fromCash: true, tables: ["2"], ...d }).text;
  assert.equal(text("seated", { walkIn: true }), "гости посажены по кассе за стол 2");
  assert.equal(text("seated", {}), "гости по резерву пришли по кассе за стол 2");
  assert.equal(text("finished", {}), "стол 2 закрыт по кассе: гости рассчитались");
  assert.equal(text("reverted", { reverted: "seat" }), "приход по кассе отменён: заказ удалён сразу после открытия");
  assert.equal(text("reverted", { reverted: "finish" }), "гости снова за столом 2: чек на кассе не закрыт");
  const deleted = reservationPhrase("crm.reservation.deleted", { fromCash: true, tables: ["2"], reason: "Заказ на кассе удалён сразу после открытия" });
  assert.equal(deleted.text, "посадка удалена по кассе");
  assert.ok(deleted.lines.includes("Причина: Заказ на кассе удалён сразу после открытия"));
});

test("откаты автоматики человеком: «Это другие гости» и «Это они»", () => {
  assert.equal(
    reservationPhrase("crm.reservation.reverted", { fromCash: true, reverted: "seat", otherGuests: true, tables: ["2"] }).text,
    "отметил(а), что за столом 2 другие гости: резерв снова ждёт",
  );
  assert.equal(
    reservationPhrase("crm.reservation.updated", { fromCash: true, action: "merge", tables: ["2"] }).text,
    "объединил(а) гостей с посадкой по кассе за столом 2",
  );
});

test("список гостей за столом: кого добавили и убрали", () => {
  const added = reservationPhrase("crm.reservation.updated", { action: "companions", added: ["Борис"], removed: [], tables: ["2"] });
  assert.equal(added.text, "записал(а), кто ещё за столом 2");
  assert.deepEqual(added.lines, ["Добавили: Борис"]);
  const both = reservationPhrase("crm.reservation.updated", { action: "companions", added: ["Борис", "Вера"], removed: ["Глеб"], tables: [] });
  assert.equal(both.text, "изменил(а) список гостей резерва");
  assert.deepEqual(both.lines, ["Добавили: Борис, Вера", "Убрали: Глеб"]);
});

test("гостей записала касса — без «записал(а)»", () => {
  const p = reservationPhrase("crm.reservation.updated", { action: "companions", fromCash: true, added: ["Борис"], removed: [], tables: ["2"] });
  assert.equal(p.text, "гости записаны по кассе за столом 2");
  assert.deepEqual(p.lines, ["Добавили: Борис"]);
});

test("«Поменять столами» и «Ещё не пришли» (524)", () => {
  const swap = reservationPhrase("crm.reservation.moved", { swap: true, swapGuest: "Анна", tables: ["5"], tablesBefore: ["3"], state: "booked" });
  assert.equal(swap.text, "поменял(а) столами резерв с резервом «Анна»");
  assert.deepEqual(swap.lines, ["Стол: 3 → 5"]);
  assert.equal(
    reservationPhrase("crm.reservation.moved", { swap: true, swapGuest: "Борис", tables: ["3"], tablesBefore: ["5"], state: "seated" }).text,
    "поменял(а) столами гостей с резервом «Борис»",
  );
  const back = reservationPhrase("crm.reservation.reverted", { reverted: "seat", notArrived: true, arrived: "20:15", tables: ["4"] });
  assert.equal(back.text, "отметил(а), что гости ещё не пришли: резерв снова ждёт");
  assert.deepEqual(back.lines, ["Отметка прихода в 20:15 стёрта"]);
});
