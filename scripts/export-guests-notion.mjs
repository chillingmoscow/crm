// Выгрузка базы гостей «CRM» из Notion для переноса (scripts/import-guests-notion.mjs).
//
//   node --experimental-strip-types scripts/export-guests-notion.mjs \
//     --data-source ef90fb62-5d25-424d-8969-041f3030fc6f --out tmp/notion-guests
//
// NOTION_TOKEN (.env.local) — интеграция с доступом к базе «CRM» и к связанным базам («Миксы»,
// «Любит», «Зона»…): без доступа к связанной базе её названия не прочитаются (unresolvedRelations).
//
// Пишет <out>/cards.json — NotionGuestCard[] (контракт — в src/lib/guests/notion-import.ts),
// и <out>/photos/<pageId>-<ключ>.<jpg|png|webp> — фото из свойства «Фотография», скачанные сразу
// после чтения страницы (ссылки Notion на файлы живут час). Ключ — хэш адреса файла без подписи
// (у внешней ссылки — адреса целиком): повторная выгрузка находит уже скачанное фото, даже если
// порядок файлов на странице поменялся. Пути фото в cards.json — относительно <out>.
//
// Внешние ссылки на фото (не файлы Notion) проверяются только по имени хоста — https, не
// IP-адрес и не локальное имя; DNS не разрешается, поэтому имя, указывающее во внутреннюю сеть,
// не распознать. Запускать только на машине владельца, не на сервере.
//
// Персональные данные: папка и файлы — только владельцу (0700/0600), вне git
// (tmp/notion-guests/ в .gitignore). В консоль — только числа; ссылки на файлы подписаны и не
// печатаются. Повторный запуск выгружает всё заново, уже скачанные фото не качает.
import { mkdir, readdir, writeFile, chmod } from "node:fs/promises";
import path from "node:path";
import { loadEnvFile } from "node:process";
import {
  PHOTO_MAX_BYTES,
  imageType,
  notionPageToCard,
  pagePhotoSources,
  pageTitle,
  photoCacheKey,
  photoContentTypeAllowed,
  photoRedirectAllowed,
  photoUrlAllowed,
  relationTitleIds,
  truncatedRelations,
} from "../src/lib/guests/notion-page.ts";

// Ошибка — одной строкой, без стека: в нём мог бы оказаться фрагмент данных.
process.on("uncaughtException", (e) => {
  console.error(e instanceof Error ? e.message : "Выгрузка остановлена");
  process.exit(1);
});
try {
  loadEnvFile(".env.local");
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}
const args = process.argv.slice(2);
function option(k) {
  const i = args.indexOf(k);
  if (i < 0 || !args[i + 1] || args[i + 1].startsWith("--")) throw new Error(`Укажите ${k}`);
  return args[i + 1];
}
const dataSource = option("--data-source");
const outDir = path.resolve(option("--out"));
// Внутри репозитория — только в tmp/notion-guests/ (она в .gitignore): данные гостей не должны
// попасть в коммит. Вне репозитория — куда угодно.
const repoRoot = path.resolve(import.meta.dirname, "..");
const within = (dir, root) => {
  const rel = path.relative(root, dir);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};
if (within(outDir, repoRoot) && !within(outDir, path.join(repoRoot, "tmp", "notion-guests")))
  throw new Error("Папка выгрузки внутри репозитория — только tmp/notion-guests/ (она не попадает в git); укажите её или папку вне репозитория");
const token = process.env.NOTION_TOKEN;
if (!token) throw new Error("Не задан NOTION_TOKEN (интеграция Notion с доступом к базе «CRM»)");
if (!/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(dataSource)) throw new Error("Неверный id базы Notion");

const API = "https://api.notion.com/v1";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0;

/** Запрос к Notion: не чаще ~3 в секунду, повтор при 429 и 5xx. Ошибка — код Notion, без тела. */
async function notion(method, pathname, body) {
  for (let attempt = 0; ; attempt++) {
    const wait = lastCall + 340 - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
    let res;
    try {
      res = await fetch(API + pathname, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Notion-Version": "2025-09-03", "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      if (attempt < 5) {
        await sleep(2000 * (attempt + 1));
        continue;
      }
      throw new Error("Notion не отвечает");
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 8) {
      const after = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(after) && after > 0 ? after * 1000 : 2000 * (attempt + 1));
      continue;
    }
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new Error(`Notion отказал: ${res.status} ${typeof json?.code === "string" ? json.code : ""}`.trim());
      err.status = res.status;
      throw err;
    }
    return json;
  }
}

/** Полный список id связи, если в странице он обрезан (has_more). id свойства Notion отдаёт уже
 * закодированным для адреса («%3AUPp») — подставляется как есть. */
async function fullRelation(pageId, propertyId) {
  if (/[/?#]/.test(propertyId)) throw new Error("Неожиданный id свойства Notion");
  const ids = [];
  let cursor;
  do {
    const q = cursor ? `?start_cursor=${encodeURIComponent(cursor)}` : "";
    const r = await notion("GET", `/pages/${pageId}/properties/${propertyId}${q}`);
    for (const item of r.results ?? []) if (typeof item?.relation?.id === "string") ids.push(item.relation.id);
    cursor = r.has_more ? r.next_cursor : null;
  } while (cursor);
  return ids;
}

// Заголовки связанных страниц — по id, один запрос на страницу. Нет доступа — null.
const titles = new Map();
let unresolvedRelations = 0;
async function loadTitles(ids) {
  for (const id of ids) {
    if (titles.has(id)) continue;
    try {
      titles.set(id, pageTitle(await notion("GET", `/pages/${id}`)));
    } catch (e) {
      if (e.status !== 404 && e.status !== 403) throw e;
      titles.set(id, null);
    }
    if (titles.get(id) === null) unresolvedRelations += 1;
  }
}

/** Скачивает фото в base.<ext>; null — не картинка, больше 5 МБ, чужой хост или нет ответа. */
async function downloadPhoto(src, base) {
  if (!photoUrlAllowed(src.url, src.kind)) return null;
  let url = src.url;
  let res;
  for (let hop = 0; ; hop++) {
    res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(60_000) });
    if (res.status < 300 || res.status >= 400) break;
    const next = new URL(res.headers.get("location") ?? "", url).href;
    await res.body?.cancel();
    if (hop >= 5 || !photoRedirectAllowed(src.kind, src.url, next)) return null;
    url = next;
  }
  if (!res.ok || !res.body) return null;
  // Внешняя ссылка — только с заявленным типом картинки; файл Notion проверяется по байтам.
  if (src.kind === "external" && !photoContentTypeAllowed(res.headers.get("content-type"))) {
    await res.body.cancel();
    return null;
  }
  if (Number(res.headers.get("content-length")) > PHOTO_MAX_BYTES) {
    await res.body.cancel();
    return null;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > PHOTO_MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const data = Buffer.concat(chunks);
  const type = imageType(data);
  if (!type) return null;
  const file = `${base}.${type.ext}`;
  await writeFile(file, data, { mode: 0o600 });
  return file;
}

await mkdir(path.join(outDir, "photos"), { recursive: true, mode: 0o700 });
await chmod(outDir, 0o700);
await chmod(path.join(outDir, "photos"), 0o700);
const have = new Set(await readdir(path.join(outDir, "photos")));

const cards = [];
let photos = 0;
let failedPhotos = 0;
let cursor;
do {
  const r = await notion("POST", `/data_sources/${dataSource}/query`, { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
  for (const page of r.results ?? []) {
    if (page?.object !== "page" || page.in_trash || page.archived) continue;
    const relations = {};
    for (const { name, propertyId } of truncatedRelations(page)) relations[name] = await fullRelation(page.id, propertyId);
    await loadTitles(relationTitleIds(page, relations));

    const local = [];
    const sources = pagePhotoSources(page);
    const seen = new Set();
    for (const src of sources) {
      const base = `${page.id}-${photoCacheKey(src)}`;
      if (seen.has(base)) continue;
      seen.add(base);
      const done = ["jpg", "png", "webp"].map((e) => `${base}.${e}`).find((f) => have.has(f));
      if (done) {
        local.push(`photos/${done}`);
        photos += 1;
        continue;
      }
      let file = null;
      try {
        file = await downloadPhoto(src, path.join(outDir, "photos", base));
      } catch {
        file = null;
      }
      if (file) {
        local.push(`photos/${path.basename(file)}`);
        photos += 1;
      } else failedPhotos += 1;
    }
    cards.push(notionPageToCard(page, { titleOf: (id) => titles.get(id) ?? undefined, relations, photos: local }));
  }
  cursor = r.has_more ? r.next_cursor : null;
} while (cursor);

const cardsFile = path.join(outDir, "cards.json");
await writeFile(cardsFile, JSON.stringify(cards), { mode: 0o600 });
await chmod(cardsFile, 0o600);
console.log(JSON.stringify({ cards: cards.length, photos, failedPhotos, unresolvedRelations }));
