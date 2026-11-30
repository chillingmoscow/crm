// Выгрузка гостей из Notion: страница базы «CRM» (ответ API, Notion-Version 2025-09-03) →
// NotionGuestCard (контракт — в шапке notion-import.ts) и проверки фото. Чистые функции без
// сети: запросы, кэш заголовков связанных страниц и скачивание фото — в
// scripts/export-guests-notion.mjs. Импорты — относительные с «.ts» (скрипт без сборки).
import { createHash } from "node:crypto";
import type { NotionGuestCard } from "./notion-import.ts";

/** Связь «Компания» остаётся списком id страниц (знакомые), остальные связи — заголовками. */
export const NOTION_COMPANY = "Компания";
/** Единственное свойство-файлы базы «CRM» с фото гостя; файлы других свойств фото не считаются. */
export const NOTION_PHOTO = "Фотография";
/** Фото больше 5 МБ не переносим (предел бакета фото гостей). */
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;

export type NotionProperty = { id?: string; type: string; has_more?: boolean } & Record<string, unknown>;
export type NotionPage = {
  object?: string;
  id: string;
  created_time: string;
  last_edited_time: string;
  archived?: boolean;
  in_trash?: boolean;
  properties: Record<string, NotionProperty>;
};

export type PageContext = {
  /** Заголовок связанной страницы по id; undefined или "" — не прочитан, связь пропускается. */
  titleOf: (id: string) => string | undefined;
  /** Полные списки id для связей с has_more (дочитаны отдельным запросом), ключ — имя свойства. */
  relations?: Record<string, string[]>;
  /** Пути скачанных фото страницы относительно папки выгрузки. */
  photos?: string[];
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
const strings = (xs: unknown[]): string[] => xs.filter((x): x is string => typeof x === "string" && x.trim() !== "");

/** Текст rich_text / title целиком (все куски подряд); пустой — null. */
function richText(v: unknown): string | null {
  if (!Array.isArray(v)) return null;
  return str(v.map((x) => (isObj(x) && typeof x.plain_text === "string" ? x.plain_text : "")).join(""));
}

function relationIds(v: unknown): string[] {
  return Array.isArray(v) ? strings(v.map((x) => (isObj(x) ? x.id : null))) : [];
}

/**
 * Значение свойства по контракту NotionGuestCard: title / rich_text / phone_number / url /
 * email → строка | null; date → start | null; select / status → название | null;
 * multi_select → названия; checkbox → boolean; number → число | null; relation → id
 * («Компания») или заголовки; people / created_by / last_edited_by → имена; files → имена
 * файлов (не ссылки: подписанные ссылки Notion живут час); formula и rollup — по их виду;
 * остальное (кнопка, проверка, место) — null.
 */
export function propertyValue(name: string, prop: unknown, ctx: PageContext): unknown {
  if (!isObj(prop) || typeof prop.type !== "string") return null;
  const v = prop[prop.type];
  switch (prop.type) {
    case "title":
    case "rich_text":
      return richText(v);
    case "phone_number":
    case "url":
    case "email":
      return str(v);
    case "date":
      return isObj(v) ? str(v.start) : null;
    case "select":
    case "status":
      return isObj(v) ? str(v.name) : null;
    case "multi_select":
      return Array.isArray(v) ? strings(v.map((x) => (isObj(x) ? x.name : null))) : [];
    case "checkbox":
      return v === true;
    case "number":
      return typeof v === "number" && Number.isFinite(v) ? v : null;
    case "relation": {
      const ids = ctx.relations?.[name] ?? relationIds(v);
      if (name === NOTION_COMPANY) return ids;
      return strings(ids.map((id) => ctx.titleOf(id)?.trim()));
    }
    case "people":
      return Array.isArray(v) ? strings(v.map((x) => (isObj(x) ? x.name : null))) : [];
    case "created_by":
    case "last_edited_by":
      return isObj(v) ? str(v.name) : null;
    case "created_time":
    case "last_edited_time":
      return str(v);
    case "files":
      return Array.isArray(v) ? strings(v.map((x) => (isObj(x) ? x.name : null))) : [];
    case "unique_id":
      if (!isObj(v) || typeof v.number !== "number") return null;
      return typeof v.prefix === "string" && v.prefix ? `${v.prefix}-${v.number}` : v.number;
    case "formula": {
      if (!isObj(v)) return null;
      if (v.type === "string") return str(v.string);
      if (v.type === "number") return typeof v.number === "number" && Number.isFinite(v.number) ? v.number : null;
      if (v.type === "boolean") return typeof v.boolean === "boolean" ? v.boolean : null;
      if (v.type === "date") return isObj(v.date) ? str(v.date.start) : null;
      return null;
    }
    case "rollup": {
      if (!isObj(v)) return null;
      if (v.type === "number") return typeof v.number === "number" && Number.isFinite(v.number) ? v.number : null;
      if (v.type === "date") return isObj(v.date) ? str(v.date.start) : null;
      if (v.type !== "array" || !Array.isArray(v.array)) return null;
      // Элементы — значения свойств связанных страниц; дочитанные списки связей к ним не относятся.
      const inner: PageContext = { titleOf: ctx.titleOf };
      return v.array
        .flatMap((x) => {
          const y = propertyValue("", x, inner);
          return Array.isArray(y) ? y : [y];
        })
        .filter((y) => y !== null && y !== "");
    }
    default:
      return null;
  }
}

/** Страница → карточка выгрузки: все свойства по имени, фото — уже скачанные файлы. */
export function notionPageToCard(page: NotionPage, ctx: PageContext): NotionGuestCard {
  const props: Record<string, unknown> = {};
  for (const [name, prop] of Object.entries(page.properties ?? {})) props[name] = propertyValue(name, prop, ctx);
  return { id: page.id, createdTime: page.created_time, lastEditedTime: page.last_edited_time, props, photos: ctx.photos ?? [] };
}

/** Заголовок страницы (свойство вида title) — для связей; без заголовка — null. */
export function pageTitle(page: { properties?: Record<string, unknown> }): string | null {
  for (const prop of Object.values(page.properties ?? {})) {
    if (isObj(prop) && prop.type === "title") return richText(prop.title)?.trim() || null;
  }
  return null;
}

/** Связи, которые в ответе обрезаны (больше 25 элементов): их дочитывают по id свойства. */
export function truncatedRelations(page: NotionPage): { name: string; propertyId: string }[] {
  return Object.entries(page.properties ?? {})
    .filter(([, p]) => p?.type === "relation" && p.has_more === true && typeof p.id === "string")
    .map(([name, p]) => ({ name, propertyId: p.id as string }));
}

/** id связанных страниц, чьи заголовки нужны карточке (все связи, кроме «Компании»). */
export function relationTitleIds(page: NotionPage, relations: Record<string, string[]> = {}): string[] {
  const ids = new Set<string>();
  for (const [name, p] of Object.entries(page.properties ?? {})) {
    if (p?.type !== "relation" || name === NOTION_COMPANY) continue;
    for (const id of relations[name] ?? relationIds(p.relation)) ids.add(id);
  }
  return [...ids];
}

export type PhotoSource = { kind: "file" | "external"; url: string };

/** Фото страницы из свойства «Фотография», по порядку: загруженные в Notion и внешние ссылки. */
export function pagePhotoSources(page: NotionPage): PhotoSource[] {
  const p = page.properties?.[NOTION_PHOTO];
  if (p?.type !== "files" || !Array.isArray(p.files)) return [];
  const out: PhotoSource[] = [];
  for (const f of p.files) {
    if (!isObj(f)) continue;
    if (f.type === "file" && isObj(f.file) && typeof f.file.url === "string") out.push({ kind: "file", url: f.file.url });
    else if (f.type === "external" && isObj(f.external) && typeof f.external.url === "string") out.push({ kind: "external", url: f.external.url });
  }
  return out;
}

/**
 * Ключ фото для кэша скачанного: у файла Notion — адрес без подписи (путь в хранилище не
 * меняется от выгрузки к выгрузке, подпись — каждый раз), у внешней ссылки — адрес целиком.
 * Порядок файлов в свойстве на ключ не влияет.
 */
export function photoCacheKey(src: PhotoSource): string {
  let stable = src.url;
  if (src.kind === "file") {
    try {
      const u = new URL(src.url);
      stable = u.origin + u.pathname;
    } catch {
      // Неразборчивый адрес скачивание всё равно отклонит.
    }
  }
  return createHash("sha256").update(`${src.kind}\n${stable}`).digest("hex").slice(0, 16);
}

// Хранилище файлов Notion: домены Notion и подписанные ссылки S3 — бакет prod-files-secure
// (prod-files-secure.s3.<регион>.amazonaws.com) или прежний путь s3.<регион>.amazonaws.com/secure.notion-static.com/….
const NOTION_FILE_HOSTS = new Set(["file.notion.so", "www.notion.so"]);
const NOTION_S3_BUCKET_HOST = /^prod-files-secure\.s3\.([a-z0-9-]+\.)?amazonaws\.com$/;
const S3_PATH_HOST = /^s3\.([a-z0-9-]+\.)?amazonaws\.com$/;
const NOTION_S3_PATHS = ["/secure.notion-static.com/", "/prod-files-secure/"];

function parseHttps(url: string): URL | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const h = u.hostname.toLowerCase();
  // Адреса и локальные имена — не «интернет-картинка»: перенос не ходит во внутреннюю сеть.
  if (/^[\d.]+$/.test(h) || h.includes(":") || h.startsWith("[") || !h.includes(".")) return null;
  if (h === "localhost" || /\.(localhost|local|internal|lan|home|test)$/.test(h)) return null;
  return u;
}

/** Ссылку можно скачивать: файл Notion — только с хранилища Notion; внешняя — любой https-хост. */
export function photoUrlAllowed(url: string, kind: PhotoSource["kind"]): boolean {
  const u = parseHttps(url);
  if (!u) return false;
  if (kind === "external") return true;
  const h = u.hostname.toLowerCase();
  if (NOTION_FILE_HOSTS.has(h) || NOTION_S3_BUCKET_HOST.test(h)) return true;
  return S3_PATH_HOST.test(h) && NOTION_S3_PATHS.some((p) => u.pathname.startsWith(p));
}

/** Переадресация: файл Notion — снова в хранилище Notion; внешняя ссылка — только на тот же хост. */
export function photoRedirectAllowed(kind: PhotoSource["kind"], first: string, next: string): boolean {
  if (!photoUrlAllowed(next, kind)) return false;
  if (kind === "file") return true;
  return new URL(first).hostname.toLowerCase() === new URL(next).hostname.toLowerCase();
}

/** Внешняя картинка — только с заявленным типом jpeg / png / webp. */
export function photoContentTypeAllowed(header: string | null): boolean {
  const t = (header ?? "").split(";")[0].trim().toLowerCase();
  return t === "image/jpeg" || t === "image/png" || t === "image/webp";
}

/** Тип картинки по первым байтам (jpeg / png / webp); остальное — null. */
export function imageType(b: Uint8Array): { ext: "jpg" | "png" | "webp"; contentType: string } | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", contentType: "image/jpeg" };
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length >= 8 && png.every((x, i) => b[i] === x)) return { ext: "png", contentType: "image/png" };
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { ext: "webp", contentType: "image/webp" };
  return null;
}
