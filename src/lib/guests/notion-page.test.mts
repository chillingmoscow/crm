import assert from "node:assert/strict";
import test from "node:test";
import { cardToRow, packBatches } from "./notion-import.ts";
import {
  imageType,
  notionPageToCard,
  pagePhotoSources,
  pageTitle,
  photoCacheKey,
  photoContentTypeAllowed,
  photoRedirectAllowed,
  photoUrlAllowed,
  propertyValue,
  relationTitleIds,
  truncatedRelations,
  type NotionPage,
} from "./notion-page.ts";

const rt = (...parts: string[]) => parts.map((plain_text) => ({ type: "text", text: { content: plain_text }, plain_text }));
const COMPANY_A = "aaaaaaaa-0000-4000-8000-000000000001";
const COMPANY_B = "aaaaaaaa-0000-4000-8000-000000000002";
const MIX_1 = "bbbbbbbb-0000-4000-8000-000000000001";
const MIX_2 = "bbbbbbbb-0000-4000-8000-000000000002";
const MIX_GONE = "bbbbbbbb-0000-4000-8000-0000000000ff";
const ZONE = "cccccccc-0000-4000-8000-000000000001";
const TITLES: Record<string, string> = { [MIX_1]: "Мята", [MIX_2]: " Ягоды ", [ZONE]: "Веранда" };
const titleOf = (id: string) => TITLES[id];

// Страница базы «CRM» в форме ответа API (2025-09-03): по свойству каждого вида, что встречается в базе.
const page: NotionPage = {
  object: "page",
  id: "11111111-2222-4333-8444-555555555555",
  created_time: "2021-03-04T05:06:00.000Z",
  last_edited_time: "2024-07-08T09:10:00.000Z",
  archived: false,
  in_trash: false,
  properties: {
    "Имя / Фамилия": { id: "title", type: "title", title: rt("Иван ", "Петров") },
    Телефон: { id: "p1", type: "phone_number", phone_number: "+7 916 123-45-67" },
    Instagram: { id: "p2", type: "url", url: "https://instagram.com/ivan" },
    Email: { id: "p3", type: "email", email: null },
    "День рождения": { id: "p4", type: "date", date: { start: "1990-05-06", end: null, time_zone: null } },
    "Первый визит": { id: "p5", type: "date", date: { start: "2021-03-04T20:00:00.000+03:00", end: null, time_zone: null } },
    "Пустая дата": { id: "p6", type: "date", date: null },
    "Место работы": { id: "p7", type: "rich_text", rich_text: rt("Банк", " «Север»") },
    "Комментарий": { id: "p8", type: "rich_text", rich_text: [] },
    Общительность: { id: "p9", type: "select", select: { id: "s1", name: "Общительный", color: "green" } },
    Алкоголь: { id: "p10", type: "select", select: null },
    "Face ID": { id: "p11", type: "select", select: { id: "s2", name: "Face ID", color: "default" } },
    Статус: { id: "p12", type: "status", status: { id: "st", name: "Активен", color: "blue" } },
    "Тип личности": { id: "p13", type: "multi_select", multi_select: [{ id: "m1", name: "Интроверт" }, { id: "m2", name: "Шутник" }] },
    Хобби: { id: "p14", type: "multi_select", multi_select: [] },
    "Постоянный гость": { id: "p15", type: "checkbox", checkbox: true },
    Исключение: { id: "p16", type: "checkbox", checkbox: false },
    Визиты: { id: "p17", type: "number", number: 12 },
    "Сумма": { id: "p18", type: "number", number: null },
    Компания: { id: "p19", type: "relation", relation: [{ id: COMPANY_A }, { id: COMPANY_B }], has_more: false },
    Миксы: { id: "p20", type: "relation", relation: [{ id: MIX_1 }, { id: MIX_GONE }], has_more: true },
    Зона: { id: "p21", type: "relation", relation: [{ id: ZONE }], has_more: false },
    "Не любит": { id: "p22", type: "relation", relation: [], has_more: false },
    Ответственный: { id: "p23", type: "people", people: [{ object: "user", id: "u1", name: "Анна" }, { object: "user", id: "u2" }] },
    "Создал": { id: "p24", type: "created_by", created_by: { object: "user", id: "u1", name: "Анна" } },
    "Изменил": { id: "p25", type: "last_edited_by", last_edited_by: { object: "user", id: "u3" } },
    "Создано": { id: "p26", type: "created_time", created_time: "2021-03-04T05:06:00.000Z" },
    "Изменено": { id: "p27", type: "last_edited_time", last_edited_time: "2024-07-08T09:10:00.000Z" },
    Фотография: {
      id: "p28",
      type: "files",
      files: [
        { name: "IMG_1.jpg", type: "file", file: { url: "https://prod-files-secure.s3.us-west-2.amazonaws.com/x/IMG_1.jpg?X-Amz-Signature=s", expiry_time: "2026-11-30T10:00:00.000Z" } },
        { name: "avatar", type: "external", external: { url: "https://cdn.example.com/a.png" } },
      ],
    },
    // Другое свойство-файлы: имена — в карточку, но фото оттуда не берутся.
    Документы: { id: "p39", type: "files", files: [{ name: "скан.jpg", type: "file", file: { url: "https://prod-files-secure.s3.us-west-2.amazonaws.com/x/scan.jpg?sig=d" } }] },
    Номер: { id: "p29", type: "unique_id", unique_id: { prefix: "G", number: 42 } },
    "Номер без префикса": { id: "p30", type: "unique_id", unique_id: { prefix: null, number: 7 } },
    "Ф-строка": { id: "p31", type: "formula", formula: { type: "string", string: "VIP" } },
    "Ф-число": { id: "p32", type: "formula", formula: { type: "number", number: 3.5 } },
    "Ф-галочка": { id: "p33", type: "formula", formula: { type: "boolean", boolean: false } },
    "Ф-дата": { id: "p34", type: "formula", formula: { type: "date", date: { start: "2022-01-01" } } },
    "Р-число": { id: "p35", type: "rollup", rollup: { type: "number", number: 5, function: "count" } },
    "Р-дата": { id: "p36", type: "rollup", rollup: { type: "date", date: { start: "2023-02-03" }, function: "latest_date" } },
    "Р-список": {
      id: "p37",
      type: "rollup",
      rollup: {
        type: "array",
        function: "show_original",
        array: [
          { type: "title", title: rt("Мята") },
          { type: "multi_select", multi_select: [{ name: "Кислый" }, { name: "Сладкий" }] },
          { type: "rich_text", rich_text: [] },
        ],
      },
    },
    Кнопка: { id: "p38", type: "button", button: {} },
  },
};

test("notionPageToCard: каждое свойство — по контракту NotionGuestCard", () => {
  const card = notionPageToCard(page, { titleOf, relations: { Миксы: [MIX_1, MIX_GONE, MIX_2] }, photos: ["photos/x-1.jpg"] });
  assert.equal(card.id, page.id);
  assert.equal(card.createdTime, "2021-03-04T05:06:00.000Z");
  assert.equal(card.lastEditedTime, "2024-07-08T09:10:00.000Z");
  assert.deepEqual(card.photos, ["photos/x-1.jpg"]);
  assert.deepEqual(card.props, {
    "Имя / Фамилия": "Иван Петров",
    Телефон: "+7 916 123-45-67",
    Instagram: "https://instagram.com/ivan",
    Email: null,
    "День рождения": "1990-05-06",
    "Первый визит": "2021-03-04T20:00:00.000+03:00",
    "Пустая дата": null,
    "Место работы": "Банк «Север»",
    "Комментарий": null,
    Общительность: "Общительный",
    Алкоголь: null,
    "Face ID": "Face ID",
    Статус: "Активен",
    "Тип личности": ["Интроверт", "Шутник"],
    Хобби: [],
    "Постоянный гость": true,
    Исключение: false,
    Визиты: 12,
    "Сумма": null,
    // «Компания» — id страниц; другие связи — заголовки (дочитанный список, непрочитанные — пропуск).
    Компания: [COMPANY_A, COMPANY_B],
    Миксы: ["Мята", "Ягоды"],
    Зона: ["Веранда"],
    "Не любит": [],
    Ответственный: ["Анна"],
    "Создал": "Анна",
    "Изменил": null,
    "Создано": "2021-03-04T05:06:00.000Z",
    "Изменено": "2024-07-08T09:10:00.000Z",
    // Файлы — именами: подписанные ссылки в выгрузку не попадают.
    Фотография: ["IMG_1.jpg", "avatar"],
    Документы: ["скан.jpg"],
    Номер: "G-42",
    "Номер без префикса": 7,
    "Ф-строка": "VIP",
    "Ф-число": 3.5,
    "Ф-галочка": false,
    "Ф-дата": "2022-01-01",
    "Р-число": 5,
    "Р-дата": "2023-02-03",
    "Р-список": ["Мята", "Кислый", "Сладкий"],
    Кнопка: null,
  });
  assert.ok(!JSON.stringify(card).includes("amazonaws"), "в карточке нет ссылок на файлы");
});

test("notionPageToCard: карточку принимает план переноса", () => {
  const row = cardToRow(notionPageToCard(page, { titleOf }));
  assert.equal(row.patch.name, "Иван Петров");
  assert.equal(row.phoneKey, "9161234567");
  assert.deepEqual([row.patch.day, row.patch.month, row.patch.year], [6, 5, 1990]);
  assert.equal(row.patch.work, "Банк «Север»");
  assert.deepEqual(row.patch.personality, ["Интроверт", "Шутник"]);
  assert.equal(row.patch.regular, true);
  assert.equal(row.faceId, true);
  assert.deepEqual((row.legacyData.fields as Record<string, unknown>).Миксы, ["Мята"]);
});

test("связи: обрезанные (has_more) и id для заголовков", () => {
  assert.deepEqual(truncatedRelations(page), [{ name: "Миксы", propertyId: "p20" }]);
  assert.deepEqual(relationTitleIds(page).sort(), [MIX_1, MIX_GONE, ZONE].sort());
  assert.deepEqual(relationTitleIds(page, { Миксы: [MIX_2] }).sort(), [MIX_2, ZONE].sort());
  assert.equal(pageTitle({ properties: { Название: { type: "title", title: rt(" Мята ") } } }), "Мята");
  assert.equal(pageTitle({ properties: { Название: { type: "title", title: [] } } }), null);
});

test("propertyValue: неизвестный вид и мусор — null", () => {
  assert.equal(propertyValue("x", { type: "verification", verification: {} }, { titleOf }), null);
  assert.equal(propertyValue("x", null, { titleOf }), null);
  assert.equal(propertyValue("x", { type: "number", number: Number.NaN }, { titleOf }), null);
  assert.equal(propertyValue("x", { type: "rich_text", rich_text: rt("  ") }, { titleOf }), null);
});

test("фото страницы: только «Фотография», файлы Notion и внешние ссылки по порядку", () => {
  assert.deepEqual(pagePhotoSources(page), [
    { kind: "file", url: "https://prod-files-secure.s3.us-west-2.amazonaws.com/x/IMG_1.jpg?X-Amz-Signature=s" },
    { kind: "external", url: "https://cdn.example.com/a.png" },
  ]);
  const rest = Object.fromEntries(Object.entries(page.properties).filter(([k]) => k !== "Фотография"));
  assert.deepEqual(pagePhotoSources({ ...page, properties: rest }), [], "«Документы» — не фото");
});

test("photoCacheKey: подпись ссылки Notion не меняет ключ, путь и внешний адрес — меняют", () => {
  const f = (url: string) => photoCacheKey({ kind: "file", url });
  const base = "https://prod-files-secure.s3.us-west-2.amazonaws.com/ws/file-1/IMG.jpg";
  assert.equal(f(`${base}?X-Amz-Signature=a&X-Amz-Date=1`), f(`${base}?X-Amz-Signature=b&X-Amz-Date=2`));
  assert.notEqual(f(`${base}?s=a`), f("https://prod-files-secure.s3.us-west-2.amazonaws.com/ws/file-2/IMG.jpg?s=a"));
  assert.notEqual(photoCacheKey({ kind: "external", url: "https://cdn.example.com/a.png?v=1" }), photoCacheKey({ kind: "external", url: "https://cdn.example.com/a.png?v=2" }));
  assert.match(f(base), /^[0-9a-f]{16}$/);
});

test("ссылки на фото: хранилище Notion, https, без внутренних адресов", () => {
  assert.ok(photoUrlAllowed("https://prod-files-secure.s3.us-west-2.amazonaws.com/a.jpg", "file"));
  assert.ok(photoUrlAllowed("https://file.notion.so/f/a.jpg", "file"));
  assert.ok(photoUrlAllowed("https://www.notion.so/image/a.jpg", "file"));
  assert.ok(!photoUrlAllowed("https://cdn.example.com/a.jpg", "file"));
  assert.ok(!photoUrlAllowed("http://file.notion.so/a.jpg", "file"));
  assert.ok(!photoUrlAllowed("https://evil-amazonaws.com/a.jpg", "file"));
  // S3 — только бакет Notion: свой хост бакета или путь Notion на общем хосте S3.
  assert.ok(photoUrlAllowed("https://s3.us-west-2.amazonaws.com/secure.notion-static.com/a/b.jpg", "file"));
  assert.ok(!photoUrlAllowed("https://s3.us-west-2.amazonaws.com/someone-else/b.jpg", "file"));
  assert.ok(!photoUrlAllowed("https://evil.s3.us-west-2.amazonaws.com/a.jpg", "file"));
  assert.ok(!photoUrlAllowed("https://ec2.us-west-2.amazonaws.com/a.jpg", "file"));
  assert.ok(photoUrlAllowed("https://cdn.example.com/a.jpg", "external"));
  for (const bad of ["http://cdn.example.com/a.jpg", "https://127.0.0.1/a.jpg", "https://[::1]/a.jpg", "https://localhost/a.jpg",
    "https://nas.local/a.jpg", "https://u:p@cdn.example.com/a.jpg", "https://cdn.example.com:8443/a.jpg", "https://intranet/a.jpg", "не ссылка"])
    assert.ok(!photoUrlAllowed(bad, "external"), bad);
  // Переадресация: внешняя — только на тот же хост; файл Notion — только в хранилище Notion.
  assert.ok(photoRedirectAllowed("external", "https://cdn.example.com/a", "https://cdn.example.com/b"));
  assert.ok(!photoRedirectAllowed("external", "https://cdn.example.com/a", "https://other.example.com/b"));
  assert.ok(photoRedirectAllowed("file", "https://file.notion.so/a", "https://prod-files-secure.s3.us-west-2.amazonaws.com/b"));
  assert.ok(!photoRedirectAllowed("file", "https://file.notion.so/a", "https://cdn.example.com/b"));
  assert.ok(photoContentTypeAllowed("image/JPEG; charset=binary"));
  assert.ok(photoContentTypeAllowed("image/webp"));
  assert.ok(!photoContentTypeAllowed("image/gif"));
  assert.ok(!photoContentTypeAllowed(null));
});

test("imageType: jpeg / png / webp по первым байтам", () => {
  assert.deepEqual(imageType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), { ext: "jpg", contentType: "image/jpeg" });
  assert.deepEqual(imageType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), { ext: "png", contentType: "image/png" });
  assert.deepEqual(imageType(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ")), { ext: "webp", contentType: "image/webp" });
  assert.equal(imageType(new TextEncoder().encode("GIF89a........")), null);
  assert.equal(imageType(new Uint8Array()), null);
});

test("packBatches: по числу и по размеру, порядок сохраняется", () => {
  const xs = [1, 2, 3, 4, 5, 6, 7];
  assert.deepEqual(packBatches(xs, 3, 1000, () => 1), [[1, 2, 3], [4, 5, 6], [7]]);
  assert.deepEqual(packBatches(xs, 100, 10, (x) => x), [[1, 2, 3, 4], [5], [6], [7]]);
  assert.deepEqual(packBatches([], 3, 10, () => 1), []);
  assert.throws(() => packBatches([1, 50], 3, 10, (x) => x), /не помещается/);
});
