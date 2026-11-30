// План переноса базы гостей из Notion (CHILLING) — чистые функции без сети и базы. Модуль
// подключает скрипт переноса под --experimental-strip-types, поэтому импорты — относительные
// с «.ts», без «@/».
//
// Формат выгрузки (контракт для экспортёра, Task 8) — NotionGuestCard:
//   id              — id страницы Notion (как в API, с дефисами);
//   createdTime     — created_time страницы, ISO с поясом;
//   lastEditedTime  — last_edited_time страницы, ISO с поясом;
//   photos          — локальные пути скачанных фото страницы (в git не попадают);
//   props           — свойства страницы, ключ — имя свойства в базе Notion как есть
//                     («Имя / Фамилия», «Телефон», «День рождения», «Instagram», «Место работы»,
//                     «Общительность», «Тип личности», «Хобби», «Алкоголь», «Перемещения»,
//                     «Лояльность», «Постоянный гость», «Каналы связи», «Face ID», «Авто»,
//                     «Исключение», «Комментарий», «Комментарий / КМ», «Обратная связь»,
//                     «Comment», «Компания» и все остальные), значения нормализованы:
//                       title / rich_text / phone_number / url / email → string | null (текст целиком);
//                       date         → "YYYY-MM-DD" или ISO-время (берётся начало) | null;
//                       select / status → string | null (название варианта);
//                       multi_select → string[] (названия вариантов);
//                       checkbox     → boolean;
//                       number       → number | null;
//                       relation     → «Компания» — string[] id связанных страниц; остальные —
//                                      string[] заголовков связанных страниц;
//                       остальное (formula, rollup, …) — любое JSON-значение, уходит в legacyData.
//                     «Face ID» — select с единственным вариантом «Face ID»: не null → true.
//
// Строки плана — формат p_rows public.crm_guest_import_notion (455) плюс `photos`: RPC не
// принимает лишних ключей, поэтому скрипт шлёт `toRpcRow(row)`, а фото загружает сам и
// пишет путь в `patch.photoPath`.
import { mergeGuestData, namesMatch, phoneKey } from "./merge-rules.ts";

export type NotionGuestCard = {
  id: string;
  createdTime: string;
  lastEditedTime: string;
  props: Record<string, unknown>;
  /** Локальные пути скачанных фото страницы. */
  photos: string[];
};

export type NotionNote = { body: string; createdAt: string };

export type NotionCardRow = {
  /** Имя со страницы (обрезанное), "" — если не указано: по нему сравниваются карточки. */
  name: string;
  phoneKey: string | null;
  /** Анкета для p_rows.patch; без имени — «Гость из Notion». */
  patch: Record<string, unknown>;
  cars: string[];
  faceId: boolean | null;
  notes: NotionNote[];
  legacyData: Record<string, unknown>;
};

/** Строка p_rows для crm_guest_import_notion — ровно эти ключи. */
export type RpcRow = {
  notionIds: string[];
  createdAt: string;
  updatedAt: string;
  guestId: string | null;
  patch: Record<string, unknown>;
  cars: string[];
  faceId: boolean | null;
  notes: NotionNote[];
  legacyData: Record<string, unknown>;
};

/** Строка плана: RpcRow и фото страниц (скрипт убирает их через toRpcRow перед вызовом RPC). */
export type ImportRow = RpcRow & { photos: string[] };

export type CrmGuestRef = { id: string; name: string; phoneKey: string };

export type NotionImportPlan = {
  rows: ImportRow[];
  friends: { a: string; b: string }[];
  reviews: { notionId: string; otherNotionId?: string; guestId?: string }[];
  stats: {
    cards: number;
    rows: number;
    created: number;
    enriched: number;
    mergedCards: number;
    reviewPairs: number;
    notes: number;
    photos: number;
    noPhone: number;
    noName: number;
  };
};

export const NOTION_NO_NAME = "Гость из Notion";
export const NOTION_EXCEPTION_NOTE = "В Notion отмечен как гость с исключениями из правил";

const NAME = "Имя / Фамилия";
const PHONE = "Телефон";
const BIRTHDAY = "День рождения";
const REGULAR = "Постоянный гость";
const FACE_ID = "Face ID";
const CARS = "Авто";
const LOYALTY = "Лояльность";
const EXCEPTION = "Исключение";
const COMPANY = "Компания";
const TEXT_FIELDS: [string, string][] = [
  ["Instagram", "instagram"],
  ["Место работы", "work"],
  ["Общительность", "sociability"],
  ["Алкоголь", "alcohol"],
  ["Перемещения", "mobility"],
];
const LIST_FIELDS: [string, string][] = [
  ["Тип личности", "personality"],
  ["Хобби", "hobbies"],
  ["Каналы связи", "channels"],
  [LOYALTY, "benefits"],
];
const NOTE_FIELDS = ["Комментарий", "Комментарий / КМ", "Обратная связь", "Comment"];
// «Исключение» своего поля не имеет и остаётся в legacyData как есть.
const MAPPED = new Set([
  NAME, PHONE, BIRTHDAY, REGULAR, FACE_ID, CARS, COMPANY,
  ...TEXT_FIELDS.map(([p]) => p), ...LIST_FIELDS.map(([p]) => p), ...NOTE_FIELDS,
]);

// Пределы crm_validate_guest_patch (441) и crm_guest_import_notion (455); длина — в символах, как length() в Postgres.
const NAME_MAX = 500;
const TEXT_MAX = 4000;
const ITEM_MAX = 500;
const LIST_MAX = 50;
const CAR_MAX = 20;
const CARS_MAX = 20;
const NOTE_MAX = 1000;
const NOTES_MAX = 50;
const IDS_MAX = 20;
const LIST_KEYS = LIST_FIELDS.map(([, k]) => k);

const chars = (s: string) => Array.from(s);
const clip = (s: string, n: number) => (chars(s).length > n ? chars(s).slice(0, n).join("") : s);

/** Текст свойства: строка без краевых пробелов, число строкой, список — через запятую; пусто — null. */
function text(v: unknown): string | null {
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (Array.isArray(v)) return text(v.filter((x) => typeof x === "string" || typeof x === "number").join(", "));
  return null;
}

/** Список свойства: непустые строки; одиночная строка — список из неё. */
function list(v: unknown): string[] {
  const xs = Array.isArray(v) ? v : [v];
  return xs.map(text).filter((x): x is string => x !== null);
}

function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);
}

function iso(s: string): string {
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new Error("Неверная дата в карточке Notion");
  return d.toISOString();
}

function lastDay(month: number, year: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Список анкеты в пределах базы: не больше 50 значений по 500 знаков. */
function clipList(xs: string[]): { list: string[]; lossy: boolean } {
  const out = xs.slice(0, LIST_MAX).map((x) => clip(x, ITEM_MAX));
  return { list: out, lossy: xs.length > LIST_MAX || out.some((x, i) => x !== xs[i]) };
}

/** Номера машин: по запятым (и «;», переводам строк), без пробелов, заглавными, 1–20 знаков, без повторов. */
function parseCars(v: unknown): { cars: string[]; lossy: boolean } {
  const cars: string[] = [];
  let lossy = false;
  for (const part of list(v).flatMap((s) => s.split(/[,;\n]/))) {
    const car = part.replace(/\s+/g, "").toUpperCase();
    if (!car) continue;
    if (chars(car).length > CAR_MAX || (cars.length >= CARS_MAX && !cars.includes(car))) lossy = true;
    else if (!cars.includes(car)) cars.push(car);
  }
  return { cars, lossy };
}

/** «<поле>» из Notion: текст — частями до 1000 знаков (префикс в каждой), по пробелу, если он близко к краю. */
function noteChunks(field: string, raw: unknown, createdAt: string): NotionNote[] {
  const t = text(raw);
  if (!t) return [];
  const prefix = `«${field}» из Notion: `;
  const room = NOTE_MAX - chars(prefix).length;
  const cs = chars(t);
  const out: NotionNote[] = [];
  for (let i = 0; i < cs.length; ) {
    let end = Math.min(i + room, cs.length);
    if (end < cs.length) {
      for (let j = end - 1; j > i + room / 2; j--) {
        if (/\s/.test(cs[j])) {
          end = j + 1;
          break;
        }
      }
    }
    out.push({ body: prefix + cs.slice(i, end).join(""), createdAt });
    i = end;
  }
  return out;
}

/**
 * Страница Notion → анкета, машины, Face ID, заметки и прочие свойства (legacyData.fields).
 * Значение, которое пришлось обрезать или отбросить (длинный текст, год вне 1900–2100, номер
 * длиннее 20 знаков), кроме того остаётся в legacyData.fields как было. Пустые свойства и
 * «Постоянный гость» = false не переносятся.
 */
export function cardToRow(card: NotionGuestCard): NotionCardRow {
  const props = card.props ?? {};
  const lossy = new Set<string>();
  const createdAt = iso(card.createdTime);
  const patch: Record<string, unknown> = {};

  const rawName = text(props[NAME]) ?? "";
  const name = clip(rawName, NAME_MAX);
  if (name !== rawName) lossy.add(NAME);
  patch.name = name || NOTION_NO_NAME;

  const contacts = text(props[PHONE]);
  if (contacts) {
    patch.contacts = clip(contacts, TEXT_MAX);
    if (patch.contacts !== contacts) lossy.add(PHONE);
  }

  const birthday = text(props[BIRTHDAY]);
  if (birthday) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(birthday);
    const [y, mo, d] = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
    const yearOk = y >= 1900 && y <= 2100;
    if (m && mo >= 1 && mo <= 12 && d >= 1 && d <= lastDay(mo, yearOk ? y : 2000)) {
      patch.day = d;
      patch.month = mo;
      if (yearOk) patch.year = y;
      else lossy.add(BIRTHDAY);
    } else lossy.add(BIRTHDAY);
  }

  for (const [prop, key] of TEXT_FIELDS) {
    const v = text(props[prop]);
    if (!v) continue;
    patch[key] = clip(v, TEXT_MAX);
    if (patch[key] !== v) lossy.add(prop);
  }
  for (const [prop, key] of LIST_FIELDS) {
    const { list: xs, lossy: cut } = clipList(list(props[prop]));
    if (xs.length) patch[key] = xs;
    if (cut) lossy.add(prop);
  }
  if (props[REGULAR] === true) patch.regular = true;

  const faceId = props[FACE_ID] === true || text(props[FACE_ID]) !== null ? true : null;
  const { cars, lossy: carsLossy } = parseCars(props[CARS]);
  if (carsLossy) lossy.add(CARS);

  const notes = NOTE_FIELDS.flatMap((f) => noteChunks(f, props[f], createdAt));
  if (props[EXCEPTION] === true && list(props[LOYALTY]).length === 0) notes.push({ body: NOTION_EXCEPTION_NOTE, createdAt });

  const fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    if (isEmpty(v) || (MAPPED.has(k) && !lossy.has(k))) continue;
    fields[k] = v;
  }

  return { name, phoneKey: phoneKey(text(props[PHONE])), patch, cars, faceId, notes, legacyData: { fields } };
}

/** Строка для RPC: без фото (их скрипт загружает сам). */
export function toRpcRow(row: ImportRow): RpcRow {
  const { notionIds, createdAt, updatedAt, guestId, patch, cars, faceId, notes, legacyData } = row;
  return { notionIds, createdAt, updatedAt, guestId, patch, cars, faceId, notes, legacyData };
}

type Prepared = { card: NotionGuestCard; row: NotionCardRow; t: number };

const normId = (id: string) => id.replace(/-/g, "").toLowerCase();
const wordCount = (name: string) => name.split(/\s+/).filter(Boolean).length;

/** Самое длинное имя кластера: больше слов, затем больше знаков; при равенстве — более ранней страницы. */
function longestName(members: Prepared[]): string {
  let best = "";
  for (const { row } of members) {
    const n = row.name;
    if (wordCount(n) > wordCount(best) || (wordCount(n) === wordCount(best) && chars(n).length > chars(best).length)) best = n;
  }
  return best;
}

/** Анкета после склейки — снова в пределах базы (контакты дописываются, списки объединяются). */
function clampPatch(p: Record<string, unknown>): Record<string, unknown> {
  const r = { ...p };
  for (const [k, v] of Object.entries(r)) {
    if (typeof v === "string") r[k] = clip(v, k === "name" ? NAME_MAX : TEXT_MAX);
    else if (LIST_KEYS.includes(k) && Array.isArray(v)) r[k] = clipList(v as string[]).list;
  }
  return r;
}

function clusterRow(members: Prepared[]): Omit<ImportRow, "guestId"> {
  let patch = members[0].row.patch;
  for (const m of members.slice(1)) patch = mergeGuestData(patch, m.row.patch);
  const longest = longestName(members);
  if (longest) patch = { ...patch, name: longest };

  const cars: string[] = [];
  for (const car of members.flatMap((m) => m.row.cars)) {
    if (cars.length < CARS_MAX && !cars.some((c) => c.toUpperCase() === car.toUpperCase())) cars.push(car);
  }
  const faces = members.map((m) => m.row.faceId);
  const faceId = faces.includes(true) ? true : faces.includes(false) ? false : null;

  const seen = new Set<string>();
  const allNotes = members.flatMap((m) => m.row.notes).filter((n) => !seen.has(n.body) && seen.add(n.body));
  const legacyData: Record<string, unknown> = { ...members[0].row.legacyData };
  const dupFields = members
    .slice(1)
    .filter((m) => Object.keys(m.row.legacyData.fields as object).length > 0)
    .map((m) => ({ notionId: m.card.id, fields: m.row.legacyData.fields }));
  if (dupFields.length) legacyData.duplicates = dupFields;
  // Больше 50 заметок RPC не примет — остаток сохраняется текстом в legacyData.
  if (allNotes.length > NOTES_MAX) legacyData.notesOverflow = allNotes.slice(NOTES_MAX).map((n) => n.body);

  const updated = members.reduce((best, m) => (Date.parse(m.card.lastEditedTime) > Date.parse(best) ? m.card.lastEditedTime : best), members[0].card.lastEditedTime);
  return {
    notionIds: members.map((m) => m.card.id),
    createdAt: iso(members[0].card.createdTime),
    updatedAt: iso(updated),
    patch: clampPatch(patch),
    cars,
    faceId,
    notes: allNotes.slice(0, NOTES_MAX),
    legacyData,
    photos: [...new Set(members.flatMap((m) => m.card.photos ?? []))],
  };
}

/**
 * План переноса:
 * 1. Страница без телефона — отдельная строка, гостя базы не ищем.
 * 2. Страницы с одним телефоном — кластеры по порядку создания: страница входит в кластер,
 *    только если имя совпадает с каждой его страницей (кластер — не больше 20 страниц).
 * 3. Кластер → одна строка: анкеты склеиваются от ранней страницы, имя — самое длинное.
 * 4. Несколько кластеров на номере — пары на разбор между их первыми страницами.
 * 5. Гость базы на том же номере: ровно один с совпавшим именем и ещё не занятый другим
 *    кластером — строка дополняет его; иначе новый гость и пара на разбор с каждым гостем
 *    базы на этом номере.
 * 6. «Компания» — знакомые между первыми страницами кластеров (внутри кластера — нет).
 */
export function planNotionImport(cards: NotionGuestCard[], crm: CrmGuestRef[]): NotionImportPlan {
  const ids = new Set<string>();
  for (const c of cards) {
    if (ids.has(normId(c.id))) throw new Error("Повторная страница в выгрузке Notion");
    ids.add(normId(c.id));
  }
  const prepared: Prepared[] = cards
    .map((card) => ({ card, row: cardToRow(card), t: Date.parse(iso(card.createdTime)) }))
    .sort((x, y) => x.t - y.t || (x.card.id < y.card.id ? -1 : x.card.id > y.card.id ? 1 : 0));

  const clusters: Prepared[][] = [];
  const byPhone = new Map<string, Prepared[][]>();
  for (const p of prepared) {
    const key = p.row.phoneKey;
    if (!key) {
      clusters.push([p]);
      continue;
    }
    const group = byPhone.get(key) ?? [];
    byPhone.set(key, group);
    const home = group.find((c) => c.length < IDS_MAX && c.every((m) => namesMatch(m.row.name, p.row.name)));
    if (home) home.push(p);
    else {
      const c = [p];
      group.push(c);
      clusters.push(c);
    }
  }

  const crmByPhone = new Map<string, CrmGuestRef[]>();
  for (const g of crm) crmByPhone.set(g.phoneKey, [...(crmByPhone.get(g.phoneKey) ?? []), g]);
  const guestOf = new Map<Prepared[], string>();
  const claimed = new Set<string>();
  const reviews: NotionImportPlan["reviews"] = [];
  for (const [key, group] of byPhone) {
    for (let i = 0; i < group.length; i++)
      for (let j = i + 1; j < group.length; j++) reviews.push({ notionId: group[i][0].card.id, otherNotionId: group[j][0].card.id });
    const guests = crmByPhone.get(key) ?? [];
    for (const c of group) {
      const name = longestName(c);
      const matches = guests.filter((g) => namesMatch(g.name, name));
      if (matches.length === 1 && !claimed.has(matches[0].id)) {
        guestOf.set(c, matches[0].id);
        claimed.add(matches[0].id);
      } else for (const g of guests) reviews.push({ notionId: c[0].card.id, guestId: g.id });
    }
  }

  const rows: ImportRow[] = clusters.map((c) => {
    const { notionIds, createdAt, updatedAt, patch, cars, faceId, notes, legacyData, photos } = clusterRow(c);
    return { notionIds, createdAt, updatedAt, guestId: guestOf.get(c) ?? null, patch, cars, faceId, notes, legacyData, photos };
  });

  const repOf = new Map<string, string>();
  for (const c of clusters) for (const m of c) repOf.set(normId(m.card.id), c[0].card.id);
  const pairs = new Map<string, { a: string; b: string }>();
  for (const p of prepared) {
    const a = repOf.get(normId(p.card.id))!;
    for (const rel of list(p.card.props?.[COMPANY])) {
      const b = repOf.get(normId(rel));
      if (!b || b === a) continue;
      const [x, y] = a < b ? [a, b] : [b, a];
      pairs.set(`${x}\n${y}`, { a: x, b: y });
    }
  }
  const friends = [...pairs.values()].sort((x, y) => (x.a === y.a ? (x.b < y.b ? -1 : 1) : x.a < y.a ? -1 : 1));

  const enriched = rows.filter((r) => r.guestId !== null).length;
  return {
    rows,
    friends,
    reviews,
    stats: {
      cards: cards.length,
      rows: rows.length,
      created: rows.length - enriched,
      enriched,
      mergedCards: cards.length - rows.length,
      reviewPairs: reviews.length,
      notes: rows.reduce((s, r) => s + r.notes.length, 0),
      photos: rows.reduce((s, r) => s + r.photos.length, 0),
      noPhone: prepared.filter((p) => !p.row.phoneKey).length,
      noName: prepared.filter((p) => !p.row.name).length,
    },
  };
}
