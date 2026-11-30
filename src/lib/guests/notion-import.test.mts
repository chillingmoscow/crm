import assert from "node:assert/strict";
import test from "node:test";
import { cardToRow, planNotionImport, toRpcRow, type NotionGuestCard, type RpcRow } from "./notion-import.ts";

const PHONE = "+7 916 123-45-67";
const KEY = "9161234567";

let seq = 0;
function card(props: Record<string, unknown>, opts: Partial<Omit<NotionGuestCard, "props">> = {}): NotionGuestCard {
  seq += 1;
  // Каждая следующая карточка — на час позже: порядок создания = порядок вызова.
  const at = (base: string) => new Date(Date.parse(base) + seq * 3_600_000).toISOString();
  return {
    id: opts.id ?? `page-${seq}`,
    createdTime: opts.createdTime ?? at("2023-01-01T00:00:00.000Z"),
    lastEditedTime: opts.lastEditedTime ?? at("2024-01-01T00:00:00.000Z"),
    props,
    photos: opts.photos ?? [],
  };
}

// Зеркало проверок crm_guest_import_notion (461) и crm_validate_guest_patch (441) для строки.
const ROW_KEYS = ["notionIds", "createdAt", "updatedAt", "guestId", "patch", "cars", "faceId", "notes", "legacyData"];
const PATCH_KEYS = [
  "name", "contacts", "instagram", "gender", "day", "month", "year", "regular", "recognized", "sociability",
  "personality", "hobbies", "work", "alcohol", "channels", "benefits", "mobility", "note", "photoPath",
];
const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(Z|[+-](\d{2})(?::?(\d{2}))?)$/;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const len = (s: string) => Array.from(s).length;
const pgTrim = (s: string) => s.replace(/^ +| +$/g, "");
// Размер `p::text` в jsonb: разделители «, » и «: »; база отклоняет анкету больше 50 000 байт.
function jsonbTextBytes(v: unknown): number {
  const b = (x: string) => Buffer.byteLength(x, "utf8");
  if (Array.isArray(v)) return 2 + v.reduce((s: number, x) => s + jsonbTextBytes(x), 0) + Math.max(0, v.length - 1) * 2;
  if (v && typeof v === "object") {
    const e = Object.entries(v);
    return 2 + e.reduce((s, [k, x]) => s + b(JSON.stringify(k)) + 2 + jsonbTextBytes(x), 0) + Math.max(0, e.length - 1) * 2;
  }
  return b(JSON.stringify(v));
}
function assertIso(v: unknown, what: string) {
  assert.equal(typeof v, "string", what);
  assert.match(v as string, ISO, what);
  assert.ok(Date.parse(v as string) <= Date.now() + 86_400_000, `${what}: в будущем`);
}
function assertRpcRow(row: RpcRow) {
  assert.deepEqual(Object.keys(row).sort(), [...ROW_KEYS].sort(), "ключи строки");
  assert.ok(Array.isArray(row.notionIds) && row.notionIds.length >= 1 && row.notionIds.length <= 20);
  for (const id of row.notionIds) assert.ok(typeof id === "string" && len(id) >= 1 && len(id) <= 200);
  assertIso(row.createdAt, "createdAt");
  assertIso(row.updatedAt, "updatedAt");
  assert.ok(row.guestId === null || (typeof row.guestId === "string" && UUID.test(row.guestId)), "guestId");
  assert.ok(row.faceId === null || typeof row.faceId === "boolean", "faceId");
  assert.ok(row.legacyData && typeof row.legacyData === "object" && !Array.isArray(row.legacyData), "legacyData");
  assert.ok(Array.isArray(row.notes) && row.notes.length <= 50, "notes");
  for (const n of row.notes) {
    assert.deepEqual(Object.keys(n).sort(), ["body", "createdAt"]);
    const b = pgTrim(n.body);
    assert.ok(len(b) >= 1 && len(b) <= 1000, `длина заметки ${len(b)}`);
    assertIso(n.createdAt, "note.createdAt");
  }
  assert.ok(Array.isArray(row.cars) && row.cars.length <= 20, "cars");
  for (const c of row.cars) assert.match(c, /^[^\sa-zа-яё]{1,20}$/u, "номер машины");
  const p = row.patch as Record<string, unknown>;
  assert.ok(jsonbTextBytes(p) <= 50_000, `размер анкеты ${jsonbTextBytes(p)}`);
  assert.ok(!JSON.stringify(row).includes("\\u0000"), "\\u0000 в строке");
  for (const [k, x] of Object.entries(p)) {
    assert.ok(PATCH_KEYS.includes(k), `ключ анкеты ${k}`);
    if (x === null) continue;
    if (k === "day" || k === "month" || k === "year") {
      assert.ok(Number.isInteger(x), k);
      const n = x as number;
      if (k === "day") assert.ok(n >= 1 && n <= 31);
      if (k === "month") assert.ok(n >= 1 && n <= 12);
      if (k === "year") assert.ok(n >= 1900 && n <= 2100);
    } else if (k === "regular" || k === "recognized") {
      assert.equal(typeof x, "boolean", k);
    } else if (["personality", "hobbies", "channels", "benefits"].includes(k)) {
      assert.ok(Array.isArray(x) && x.length <= 50, k);
      for (const e of x as unknown[]) assert.ok(typeof e === "string" && len(e) <= 500, k);
    } else {
      assert.equal(typeof x, "string", k);
      assert.ok(len(x as string) <= (k === "name" ? 500 : 4000), k);
      if (k === "name") assert.notEqual(pgTrim(x as string), "");
    }
  }
  if (row.guestId === null) assert.ok(typeof p.name === "string" && pgTrim(p.name) !== "", "имя нового гостя");
  if ((p.day == null) !== (p.month == null)) assert.fail("день и месяц рождения — вместе");
}

test("cardToRow fields", () => {
  const c = card({
    "Имя / Фамилия": "  Иван Петров ",
    "Телефон": PHONE,
    "День рождения": "2023-12-03",
    "Instagram": "@ivan",
    "Место работы": "Яндекс",
    "Общительность": "Общительный",
    "Тип личности": ["Спокойный", "Вежливый"],
    "Хобби": ["Кино"],
    "Алкоголь": "Виски",
    "Перемещения": "Без проблем",
    "Лояльность": ["Нет ограничений на времяпровождение"],
    "Постоянный гость": true,
    "Каналы связи": ["Telegram"],
    "Face ID": "Face ID",
    "Авто": "а123вс 77, Х 777 ХХ 199",
    "Исключение": true,
    "Комментарий": "x".repeat(2500),
    "Комментарий / КМ": "Любит угловой стол",
    "Обратная связь": null,
    "Comment": "  ",
    "Кальян": ["Мята"],
    "Зона": null,
    "Клиент QR": true,
    "Компания": ["page-x"],
  });
  const r = cardToRow(c);
  assert.equal(r.name, "Иван Петров");
  assert.equal(r.phoneKey, KEY);
  assert.deepEqual(r.patch, {
    name: "Иван Петров",
    contacts: PHONE,
    day: 3,
    month: 12,
    year: 2023,
    instagram: "@ivan",
    work: "Яндекс",
    sociability: "Общительный",
    personality: ["Спокойный", "Вежливый"],
    hobbies: ["Кино"],
    alcohol: "Виски",
    mobility: "Без проблем",
    benefits: ["Нет ограничений на времяпровождение"],
    regular: true,
    channels: ["Telegram"],
  });
  assert.deepEqual(r.cars, ["А123ВС77", "Х777ХХ199"]);
  assert.equal(r.faceId, true);
  // 2 500 знаков «Комментария» → 3 части, плюс «Комментарий / КМ»; «Исключение» при «Лояльности» — без заметки.
  assert.equal(r.notes.length, 4);
  for (const n of r.notes.slice(0, 3)) {
    assert.ok(n.body.startsWith("«Комментарий» из Notion: "));
    assert.ok(len(n.body) <= 1000);
    assert.equal(n.createdAt, c.createdTime);
  }
  assert.equal(r.notes.slice(0, 3).reduce((s, n) => s + n.body.length - "«Комментарий» из Notion: ".length, 0), 2500);
  assert.equal(r.notes[3].body, "«Комментарий / КМ» из Notion: Любит угловой стол");
  // В legacyData.fields — все непустые свойства страницы как были, разобранные в анкету тоже.
  const nonEmpty = Object.fromEntries(Object.entries(c.props).filter(([k]) => !["Обратная связь", "Comment", "Зона"].includes(k)));
  assert.deepEqual(r.legacyData, { fields: nonEmpty });
});

test("cardToRow: пустые поля, ДР вне диапазона, без Face ID", () => {
  const r = cardToRow(card({ "Имя / Фамилия": "Олег", "День рождения": "1800-05-07", "Face ID": null, "Постоянный гость": false }));
  assert.equal(r.phoneKey, null);
  assert.deepEqual(r.patch, { name: "Олег", day: 7, month: 5 });
  assert.equal(r.faceId, null);
  assert.deepEqual(r.cars, []);
  assert.deepEqual(r.notes, []);
  // Год вне 1900–2100 отброшен — исходная дата остаётся в legacyData.
  assert.deepEqual(r.legacyData, { fields: { "Имя / Фамилия": "Олег", "День рождения": "1800-05-07", "Постоянный гость": false } });
});

test("cardToRow: «Исключение» без «Лояльности» → заметка", () => {
  const c = card({ "Имя / Фамилия": "Олег", "Исключение": true, "Лояльность": [] });
  const r = cardToRow(c);
  assert.deepEqual(r.notes, [{ body: "В Notion отмечен как гость с исключениями из правил", createdAt: c.createdTime }]);
});

test("cardToRow: длинные строки обрезаются, сырое значение — в legacyData", () => {
  const r = cardToRow(card({ "Имя / Фамилия": "Я".repeat(600), "Место работы": "w".repeat(5000), "Авто": "A1, " + "B".repeat(25) }));
  assert.equal(len(r.patch.name as string), 500);
  assert.equal((r.patch.work as string).length, 4000);
  assert.deepEqual(r.cars, ["A1"]);
  const f = r.legacyData.fields as Record<string, unknown>;
  assert.equal((f["Имя / Фамилия"] as string).length, 600);
  assert.equal((f["Место работы"] as string).length, 5000);
  assert.equal(f["Авто"], "A1, " + "B".repeat(25));
});

test("planNotionImport merge", () => {
  const a = card({ "Имя / Фамилия": "Иван", "Телефон": PHONE, "Хобби": ["Кино"] }, { photos: ["a.jpg"] });
  const b = card({ "Имя / Фамилия": "Иван Петров", "Телефон": "8 (916) 123-45-67", "Хобби": ["Футбол"] }, { photos: ["b.jpg"] });
  const plan = planNotionImport([b, a], []);
  assert.equal(plan.rows.length, 1);
  const row = plan.rows[0];
  assert.deepEqual(row.notionIds, [a.id, b.id]);
  assert.equal(row.patch.name, "Иван Петров");
  assert.deepEqual(row.patch.hobbies, ["Кино", "Футбол"]);
  assert.equal(row.createdAt, a.createdTime);
  assert.equal(row.updatedAt, b.lastEditedTime);
  assert.deepEqual(row.photos, ["a.jpg", "b.jpg"]);
  assert.equal(row.guestId, null);
  assert.deepEqual(plan.reviews, []);
  assertRpcRow(toRpcRow(row));
});

test("planNotionImport transitive", () => {
  const cards = [
    card({ "Имя / Фамилия": "Иван", "Телефон": PHONE }),
    card({ "Имя / Фамилия": "Иван Петров", "Телефон": PHONE }),
    card({ "Имя / Фамилия": "Иван Сидоров", "Телефон": PHONE }),
  ];
  const plan = planNotionImport(cards, []);
  assert.equal(plan.rows.length, 2);
  assert.deepEqual(plan.rows[0].notionIds, [cards[0].id, cards[1].id]);
  assert.deepEqual(plan.rows[1].notionIds, [cards[2].id]);
  assert.deepEqual(plan.reviews, [{ notionId: cards[0].id, otherNotionId: cards[2].id }]);
});

test("planNotionImport crm match", () => {
  const guestId = "11111111-2222-3333-4444-555555555555";
  const plan = planNotionImport([card({ "Имя / Фамилия": "Иван", "Телефон": PHONE })], [{ id: guestId, name: "Петров Иван", phoneKey: KEY }]);
  assert.equal(plan.rows[0].guestId, guestId);
  assert.equal(plan.stats.enriched, 1);
  assert.equal(plan.stats.created, 0);
  assert.deepEqual(plan.reviews, []);
  assertRpcRow(toRpcRow(plan.rows[0]));
});

test("planNotionImport crm conflict", () => {
  const guestId = "11111111-2222-3333-4444-555555555555";
  const c = card({ "Имя / Фамилия": "Иван", "Телефон": PHONE });
  const plan = planNotionImport([c], [{ id: guestId, name: "Мария", phoneKey: KEY }]);
  assert.equal(plan.rows[0].guestId, null);
  assert.deepEqual(plan.reviews, [{ notionId: c.id, guestId }]);
  assert.equal(plan.stats.created, 1);
});

test("planNotionImport: гость CRM достаётся одному кластеру", () => {
  const guestId = "11111111-2222-3333-4444-555555555555";
  const other = "66666666-2222-3333-4444-555555555555";
  const a = card({ "Имя / Фамилия": "Иван Петров", "Телефон": PHONE });
  const b = card({ "Имя / Фамилия": "Иван Сидоров", "Телефон": PHONE });
  const plan = planNotionImport([a, b], [{ id: guestId, name: "Иван", phoneKey: KEY }, { id: other, name: "Мария", phoneKey: KEY }]);
  assert.equal(plan.rows[0].guestId, guestId);
  assert.equal(plan.rows[1].guestId, null);
  assert.deepEqual(plan.reviews, [
    { notionId: a.id, otherNotionId: b.id },
    { notionId: b.id, guestId },
    { notionId: b.id, guestId: other },
  ]);
});

test("planNotionImport: без телефона — не переносится", () => {
  const plan = planNotionImport(
    [card({ "Имя / Фамилия": "Олег" }), card({ "Имя / Фамилия": "Олег", "Телефон": "нет" }), card({ "Имя / Фамилия": "Олег", "Телефон": "+7 926 000-11-22" })],
    [],
  );
  assert.equal(plan.rows.length, 1);
  assert.equal(plan.stats.cards, 3);
  assert.equal(plan.stats.noPhone, 2);
  assert.equal(plan.stats.mergedCards, 0);
  assert.equal(plan.rows[0].patch.contacts, "+7 926 000-11-22");
});

test("planNotionImport: без имени — не переносится", () => {
  const plan = planNotionImport(
    [card({ "Имя / Фамилия": "  ", "Телефон": PHONE }), card({ "Имя / Фамилия": null, "Телефон": PHONE }), card({ "Имя / Фамилия": "Иван", "Телефон": PHONE })],
    [],
  );
  assert.equal(plan.rows.length, 1);
  assert.equal(plan.rows[0].patch.name, "Иван");
  assert.equal(plan.stats.cards, 3);
  assert.equal(plan.stats.noName, 2);
  assert.equal(plan.stats.mergedCards, 0);
  assert.equal(plan.reviews.length, 0);
  for (const r of plan.rows) assertRpcRow(toRpcRow(r));
});

test("planNotionImport: «Компания» — знакомые между кластерами, без пар внутри", () => {
  const a = card({ "Имя / Фамилия": "Иван", "Телефон": PHONE }, { id: "p-a" });
  const b = card({ "Имя / Фамилия": "Иван Петров", "Телефон": PHONE, "Компания": ["p-a", "p-c", "p-missing"] }, { id: "p-b" });
  const c = card({ "Имя / Фамилия": "Мария", "Телефон": "+7 926 000-11-22", "Компания": ["p-b", "p-a"] }, { id: "p-c" });
  // id связи без дефисов (как бывает в выгрузке Notion) — та же страница.
  const d = card({ "Имя / Фамилия": "Олег", "Телефон": "+7 926 000-33-44", "Компания": ["PC"] }, { id: "p-d" });
  // Страница без телефона не переносится — связь с ней пропадает.
  const e = card({ "Имя / Фамилия": "Пётр", "Компания": ["p-a"] }, { id: "p-e" });
  const plan = planNotionImport([a, b, c, d, e], []);
  assert.equal(plan.rows.length, 3);
  assert.deepEqual(plan.friends, [{ a: "p-a", b: "p-c" }, { a: "p-c", b: "p-d" }]);
});

test("planNotionImport: строки проходят проверку RPC, фото — вне строки", () => {
  const cards = [
    card({ "Имя / Фамилия": "Иван", "Телефон": PHONE, "Комментарий": "a".repeat(1200), "Авто": "a1" }, { photos: ["1.jpg"] }),
    card({ "Имя / Фамилия": "Иван Петров", "Телефон": PHONE, "День рождения": "1990-02-28T00:00:00.000+03:00", "Авто": "A1, b2", "Face ID": "Face ID" }),
    card({ "Имя / Фамилия": "Ольга", "Телефон": "+7 926 000-55-66", "Исключение": true, "Лояльность": [], "Тип личности": Array.from({ length: 60 }, (_, i) => `t${i}`) }),
  ];
  const plan = planNotionImport(cards, []);
  for (const r of plan.rows) {
    const rpc = toRpcRow(r);
    assert.ok(!("photos" in rpc));
    assertRpcRow(rpc);
  }
  assert.deepEqual(plan.rows[0].cars, ["A1", "B2"]);
  assert.equal(plan.rows[0].faceId, true);
  assert.deepEqual([plan.rows[0].patch.day, plan.rows[0].patch.month, plan.rows[0].patch.year], [28, 2, 1990]);
  assert.equal((plan.rows[1].patch.personality as string[]).length, 50);
  assert.equal(plan.stats.photos, 1);
});

test("stats", () => {
  const guestId = "11111111-2222-3333-4444-555555555555";
  const cards = [
    card({ "Имя / Фамилия": "Иван", "Телефон": PHONE, "Комментарий": "привет" }, { photos: ["1.jpg", "2.jpg"] }),
    card({ "Имя / Фамилия": "Иван Петров", "Телефон": PHONE }),
    card({ "Имя / Фамилия": "Мария", "Телефон": PHONE }),
    card({ "Имя / Фамилия": "Олег" }),
    card({ "Имя / Фамилия": "Олег", "Телефон": "+7 926 000-11-22" }),
  ];
  const plan = planNotionImport(cards, [{ id: guestId, name: "Иван", phoneKey: KEY }]);
  const s = plan.stats;
  assert.equal(s.cards, 5);
  assert.equal(s.rows, plan.rows.length);
  assert.equal(s.rows, 3);
  assert.equal(s.created + s.enriched, s.rows);
  assert.equal(s.enriched, 1);
  assert.equal(s.mergedCards, s.cards - s.noName - s.noPhone - s.rows);
  assert.equal(s.reviewPairs, plan.reviews.length);
  assert.equal(s.notes, 1);
  assert.equal(s.photos, 2);
  assert.equal(s.noPhone, 1);
  assert.equal(s.noName, 0);
});

test("planNotionImport: повторный id карточки — ошибка", () => {
  const a = card({ "Имя / Фамилия": "Иван" }, { id: "same" });
  const b = card({ "Имя / Фамилия": "Олег" }, { id: "same" });
  assert.throws(() => planNotionImport([a, b], []));
});

test("planNotionImport: большая анкета — до 50 000 байт, отрезанное — в legacyData.clipped", () => {
  const big = (ch: string) => ch.repeat(4000);
  const props: Record<string, unknown> = {
    "Имя / Фамилия": "Иван",
    "Телефон": PHONE + "\n" + "Т".repeat(3900),
    "Instagram": big("И"),
    "Место работы": big("М"),
    "Общительность": big("О"),
    "Алкоголь": big("А"),
    "Перемещения": big("П"),
    "Тип личности": Array.from({ length: 50 }, (_, i) => `${i}${"Ж".repeat(490)}`),
  };
  const plan = planNotionImport([card(props)], []);
  const row = plan.rows[0];
  assertRpcRow(toRpcRow(row));
  const clipped = row.legacyData.clipped as Record<string, string | string[]>;
  assert.ok(clipped && Object.keys(clipped).length > 0);
  for (const [prop, key] of [["Instagram", "instagram"], ["Место работы", "work"], ["Общительность", "sociability"], ["Алкоголь", "alcohol"], ["Перемещения", "mobility"]]) {
    assert.equal(((row.patch[key] as string | undefined) ?? "") + ((clipped[key] as string | undefined) ?? ""), props[prop]);
  }
  assert.deepEqual([...((row.patch.personality as string[] | undefined) ?? []), ...((clipped.personality as string[] | undefined) ?? [])], props["Тип личности"]);
});

test("planNotionImport: склейка сверх пределов — хвосты в legacyData.clipped", () => {
  const a = card({ "Имя / Фамилия": "Иван", "Телефон": PHONE + "\n" + "a".repeat(2900), "Хобби": Array.from({ length: 30 }, (_, i) => `a${i}`) });
  const b = card({ "Имя / Фамилия": "Иван", "Телефон": PHONE + "\n" + "b".repeat(2900), "Хобби": Array.from({ length: 30 }, (_, i) => `b${i}`) });
  const row = planNotionImport([a, b], []).rows[0];
  assertRpcRow(toRpcRow(row));
  const merged = PHONE + "\n" + "a".repeat(2900) + "\n" + "b".repeat(2900);
  const clipped = row.legacyData.clipped as Record<string, string | string[]>;
  assert.equal(len(row.patch.contacts as string), 4000);
  assert.equal((row.patch.contacts as string) + clipped.contacts, merged);
  assert.deepEqual(clipped.hobbies, Array.from({ length: 10 }, (_, i) => `b${i + 20}`));
});

test("cardToRow: \\u0000 убирается из текста и legacyData", () => {
  const r = cardToRow(card({ "Имя / Фамилия": "Ив\u0000ан", "Кальян": ["Мя\u0000та"], "Ключ\u0000": "x" }));
  assert.equal(r.name, "Иван");
  assert.deepEqual(r.legacyData, { fields: { "Имя / Фамилия": "Иван", "Кальян": ["Мята"], "Ключ": "x" } });
});

test("cardToRow: свойство не того вида — в legacyData.fields", () => {
  const r = cardToRow(card({ "Имя / Фамилия": "Иван", "Постоянный гость": "да", "Телефон": { number: "+7 916" }, "Хобби": ["Кино", { x: 1 }] }));
  assert.equal(r.patch.regular, undefined);
  assert.equal(r.patch.contacts, undefined);
  assert.deepEqual(r.patch.hobbies, ["Кино"]);
  assert.deepEqual(r.legacyData.fields, { "Имя / Фамилия": "Иван", "Постоянный гость": "да", "Телефон": { number: "+7 916" }, "Хобби": ["Кино", { x: 1 }] });
});

test("planNotionImport: значения второй страницы кластера, проигравшие склейку, — в legacyData.duplicates", () => {
  const a = card({ "Имя / Фамилия": "Иван", "Телефон": PHONE, "День рождения": "1990-03-05", "Место работы": "Яндекс" });
  const b = card({ "Имя / Фамилия": "Иван Петров", "Телефон": "8 916 123 45 67", "День рождения": "1991-07-08", "Место работы": "Сбер" });
  const plan = planNotionImport([a, b], []);
  assert.equal(plan.rows.length, 1);
  const row = plan.rows[0];
  assert.deepEqual([row.patch.day, row.patch.month, row.patch.year, row.patch.work], [5, 3, 1990, "Яндекс"]);
  assert.deepEqual((row.legacyData.fields as Record<string, unknown>)["День рождения"], "1990-03-05");
  assert.deepEqual(row.legacyData.duplicates, [{ notionId: b.id, fields: b.props }]);
  assertRpcRow(toRpcRow(row));
});

test("planNotionImport: страница, дополнившая гостя базы, хранит свои значения", () => {
  const guestId = "11111111-2222-3333-4444-555555555555";
  const c = card({ "Имя / Фамилия": "Иван", "Телефон": PHONE, "День рождения": "1990-03-05" });
  const plan = planNotionImport([c], [{ id: guestId, name: "Иван Петров", phoneKey: KEY }]);
  assert.equal(plan.rows[0].guestId, guestId);
  assert.deepEqual(plan.rows[0].legacyData.fields, c.props);
});

test("planNotionImport: «Исключение» в кластере — по склеенной «Лояльности»", () => {
  const withLoyalty = planNotionImport(
    [card({ "Имя / Фамилия": "Иван", "Телефон": PHONE, "Исключение": true }), card({ "Имя / Фамилия": "Иван", "Телефон": PHONE, "Лояльность": ["Нет ограничений на времяпровождение"] })],
    [],
  );
  assert.deepEqual(withLoyalty.rows[0].notes, []);
  const a = card({ "Имя / Фамилия": "Иван", "Телефон": PHONE });
  const b = card({ "Имя / Фамилия": "Иван", "Телефон": PHONE, "Исключение": true });
  const c = card({ "Имя / Фамилия": "Иван", "Телефон": PHONE, "Исключение": true });
  const without = planNotionImport([a, b, c], []);
  assert.deepEqual(without.rows[0].notes, [{ body: "В Notion отмечен как гость с исключениями из правил", createdAt: b.createdTime }]);
});

test("planNotionImport: пары на номере — звездой, заглушка без пар, гостей базы — до 10", () => {
  const four = ["Анна", "Борис", "Вера", "Глеб"].map((n) => card({ "Имя / Фамилия": n, "Телефон": PHONE }));
  assert.deepEqual(
    planNotionImport(four, []).reviews,
    four.slice(1).map((c) => ({ notionId: four[0].id, otherNotionId: c.id })),
  );

  const guestId = "11111111-2222-3333-4444-555555555555";
  const crowded = Array.from({ length: 11 }, (_, i) => card({ "Имя / Фамилия": `Гость${i}`, "Телефон": PHONE }));
  const plan = planNotionImport(crowded, [{ id: guestId, name: "Мария", phoneKey: KEY }]);
  assert.equal(plan.rows.length, 11);
  assert.deepEqual(plan.reviews, []);
  assert.equal(plan.stats.crowdedPhones, 1);

  const guests = Array.from({ length: 12 }, (_, i) => ({ id: `${String(i).padStart(8, "0")}-2222-3333-4444-555555555555`, name: "Мария", phoneKey: KEY }));
  const capped = planNotionImport([card({ "Имя / Фамилия": "Иван", "Телефон": PHONE })], guests);
  assert.equal(capped.reviews.length, 10);
  assert.equal(capped.stats.crowdedPhones, 0);
});

test("planNotionImport: пустой или длинный id страницы — ошибка", () => {
  assert.throws(() => planNotionImport([card({ "Имя / Фамилия": "Иван" }, { id: " " })], []), /id страницы/);
  assert.throws(() => planNotionImport([card({ "Имя / Фамилия": "Иван" }, { id: "x".repeat(201) })], []), /id страницы/);
  assert.equal(planNotionImport([card({ "Имя / Фамилия": "Иван", "Телефон": PHONE }, { id: "x".repeat(200) })], []).rows.length, 1);
});
