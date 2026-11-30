// Перенос гостей из Notion (заведение CHILLING) по выгрузке scripts/export-guests-notion.mjs.
//
// 1. Подготовка — снимок гостей базы, план переноса, манифест (без записи в базу):
//   node --experimental-strip-types scripts/import-guests-notion.mjs --cards tmp/notion-guests/cards.json \
//     --venue <uuid заведения> --actor <uuid владельца аккаунта> --manifest tmp/notion-guests/manifest.json
//   Печатает stats и sha256 манифеста.
// 2. Применение — тот же вызов с --apply --confirm <sha256 манифеста>: загружает фото в
//   crm-guest-photos/<account>/guests/<uuid>.<ext> (имя файла задано в манифесте; уже
//   загруженное не грузится), шлёт строки пакетами (ROWS_PER_CALL = 250 строк, не больше 15 МБ;
//   --rows-per-call N — меньше, если база медленнее), затем знакомых и пары на разбор (до
//   20 000 в вызове). Повтор безопасен: перенесённые страницы пропускаются. По каждому пакету
//   печатается время (ms): пакет обязан уложиться в statement_timeout базы (локально у
//   authenticator — 8 с; на проде проверить `select rolconfig from pg_roles where rolname in
//   ('authenticator','service_role')` до запуска).
//
// Нелокальная база (NEXT_PUBLIC_SUPABASE_URL) — только с --allow-remote, на подготовке и на
// применении; перед применением — предупреждение и 10 секунд на отмену (Ctrl+C).
//
// Фото из Notion грузится только новому гостю или гостю базы без фото по снимку (склейка не
// заменяет фото, иначе файл остался бы ничьим). Ничьим файл всё же может остаться, если гость
// получил фото уже после снимка, или манифест подготовлен заново в другом месте / удалён между
// применениями (тогда то же фото загрузится под новым именем); такие файлы безвредны.
//
// Ответ применения: `reviews` может быть меньше stats.reviewPairs — пару с тем же гостем уже
// завёл разбор совпавших телефонов в пакете строк (phoneConflicts). Пара не теряется: она в
// «Разборе дублей» под другим источником.
//
// Манифест и выгрузка — персональные данные: 0600, вне git; в консоль — только числа.
import { readFile, writeFile, chmod } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { loadEnvFile } from "node:process";
import { createClient } from "@supabase/supabase-js";
import { packBatches, planNotionImport, toRpcRow } from "../src/lib/guests/notion-import.ts";
import { PHOTO_MAX_BYTES, imageType } from "../src/lib/guests/notion-page.ts";

const BUCKET = "crm-guest-photos";
// 250 строк: на 10 000 гостей в аккаунте и 5 000 страниц локально пакет из 500 строк — 0,23–0,25 с
// без очереди, 250 — вдвое меньше; запас под медленный прод и под ожидание блокировок
// (ожидание тоже идёт в statement_timeout), а блокировка гостей заведения держится короче.
const ROWS_PER_CALL = 250;
const BYTES_PER_CALL = 15 * 1024 * 1024;
const PAIRS_PER_CALL = 20_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STALE = "Гость для переноса недоступен";

// Ошибка — одной строкой, без стека и без фрагментов файлов.
process.on("uncaughtException", (e) => {
  console.error(e instanceof Error ? e.message : "Перенос остановлен");
  process.exit(1);
});
try {
  loadEnvFile(".env.local");
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}
const args = process.argv.slice(2);
const flag = (k) => args.includes(k);
function option(k) {
  const i = args.indexOf(k);
  if (i < 0 || !args[i + 1] || args[i + 1].startsWith("--")) throw new Error(`Укажите ${k}`);
  return args[i + 1];
}
const cardsPath = path.resolve(option("--cards"));
const manifestPath = path.resolve(option("--manifest"));
const venueId = option("--venue");
const actorId = option("--actor");
if (!UUID.test(venueId) || !UUID.test(actorId)) throw new Error("--venue и --actor — uuid");
const apply = flag("--apply");
const rowsPerCall = flag("--rows-per-call") ? Number(option("--rows-per-call")) : ROWS_PER_CALL;
if (!Number.isInteger(rowsPerCall) || rowsPerCall < 1 || rowsPerCall > 1000) throw new Error("--rows-per-call — от 1 до 1000");

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error("Не настроены NEXT_PUBLIC_SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY");
const origin = new URL(url).origin;
const local = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname);
if (!local && !flag("--allow-remote")) throw new Error("Нелокальная база — только с --allow-remote после проверки на локальной");
const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const bytes = (v) => Buffer.byteLength(JSON.stringify(v));
const photosDir = path.dirname(cardsPath);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** JSON из файла; повреждённый — наш текст, без фрагмента содержимого. */
function parseJson(buf, broken) {
  try {
    return JSON.parse(buf.toString("utf8"));
  } catch {
    throw new Error(broken);
  }
}

/** Файл фото из выгрузки: путь внутри папки выгрузки. */
function photoFile(rel) {
  const abs = path.resolve(photosDir, rel);
  if (path.relative(photosDir, abs).startsWith("..") || path.isAbsolute(path.relative(photosDir, abs))) throw new Error("Фото вне папки выгрузки");
  return abs;
}

/** Текст ошибки базы: русский — как есть (наши тексты без персональных данных), прочее — код. */
function dbError(e, what) {
  const m = typeof e?.message === "string" ? e.message : "";
  if (/[А-Яа-яЁё]/.test(m)) return new Error(`${what}: ${m}`);
  return new Error(`${what}${e?.code ? ` (код ${e.code})` : ""}`);
}

async function writePrivate(file, text) {
  await writeFile(file, text, { mode: 0o600 });
  await chmod(file, 0o600);
}

if (!apply) {
  // ---------- Подготовка ----------
  const cardsRaw = await readFile(cardsPath);
  const cards = parseJson(cardsRaw, "Выгрузка повреждена");
  if (!Array.isArray(cards)) throw new Error("Неизвестный формат выгрузки Notion");

  const venue = await db.from("venues").select("account_id").eq("id", venueId).is("archived_at", null).maybeSingle();
  if (venue.error) throw dbError(venue.error, "Заведение не прочитано");
  if (!venue.data) throw new Error("Заведение недоступно");
  const accountId = venue.data.account_id;

  const snap = await db.rpc("crm_guest_import_snapshot", { p_venue: venueId });
  if (snap.error) throw dbError(snap.error, "Снимок гостей не получен");
  if (!Array.isArray(snap.data)) throw new Error("Неизвестный формат снимка гостей");
  const crm = snap.data.map((g) => ({ id: g.id, name: g.name ?? "", phoneKey: g.phoneKey, hasPhoto: g.hasPhoto === true }));
  const hasPhoto = new Map(crm.map((g) => [g.id, g.hasPhoto]));

  const plan = planNotionImport(cards, crm);

  // Имена файлов фото из прежнего манифеста того же аккаунта: повторная подготовка (например,
  // после «обновите снимок») не грузит то же фото под новым именем.
  const previous = new Map();
  try {
    const old = parseJson(await readFile(manifestPath), "Манифест повреждён");
    if (old?.accountId === accountId) for (const r of old.rows ?? []) if (r.photo) previous.set(r.photo.file, r.photo.path);
  } catch (e) {
    if (e.code !== "ENOENT" && e.message !== "Манифест повреждён") throw e;
  }

  let photoUploads = 0;
  let badPhotos = 0;
  const rows = [];
  for (const row of plan.rows) {
    const rpc = toRpcRow(row);
    let photo = null;
    if (row.photos.length > 0 && (row.guestId === null || !hasPhoto.get(row.guestId))) {
      for (const rel of row.photos) {
        let data;
        try {
          data = await readFile(photoFile(rel));
        } catch {
          badPhotos += 1;
          continue;
        }
        const type = data.length <= PHOTO_MAX_BYTES ? imageType(data) : null;
        if (!type) {
          badPhotos += 1;
          continue;
        }
        const kept = previous.get(rel);
        const storagePath = kept?.endsWith(`.${type.ext}`) ? kept : `${accountId}/guests/${randomUUID()}.${type.ext}`;
        photo = { file: rel, path: storagePath, contentType: type.contentType, size: data.length, sha256: sha256(data) };
        rpc.patch = { ...rpc.patch, photoPath: storagePath };
        photoUploads += 1;
        break;
      }
    }
    if (bytes(rpc) > BYTES_PER_CALL) throw new Error("Строка переноса гостя не помещается в пакет");
    rows.push({ rpc, photo });
  }

  const manifest = {
    version: 1,
    supabase: origin,
    accountId,
    venueId,
    actorId,
    cardsSha256: sha256(cardsRaw),
    preparedAt: new Date().toISOString(),
    stats: { ...plan.stats, photoUploads, badPhotos, friends: plan.friends.length },
    rows,
    friends: plan.friends,
    reviews: plan.reviews,
  };
  const text = JSON.stringify(manifest);
  await writePrivate(manifestPath, text);
  console.log(JSON.stringify({ stats: manifest.stats, sha256: sha256(text) }));
} else {
  // ---------- Применение ----------
  const raw = await readFile(manifestPath);
  if (option("--confirm") !== sha256(raw)) throw new Error("--confirm не совпадает с sha256 манифеста — проверьте подготовку и передайте её sha256");
  const manifest = parseJson(raw, "Манифест повреждён");
  if (manifest.version !== 1 || manifest.venueId !== venueId || manifest.actorId !== actorId) throw new Error("Манифест подготовлен для другого заведения или владельца");
  if (manifest.supabase !== origin) throw new Error("Манифест подготовлен на другой базе — подготовьте его на этой");
  if (sha256(await readFile(cardsPath)) !== manifest.cardsSha256) throw new Error("Выгрузка Notion изменилась после подготовки — подготовьте манифест заново");
  if (!local) {
    console.log("Перенос блокирует создание гостей и правки резервов на время пакета — запускайте вне часов работы");
    for (let i = 10; i > 0; i--) {
      process.stdout.write(`\rЗапуск через ${i} с — Ctrl+C для отмены `);
      await sleep(1000);
    }
    process.stdout.write("\n");
  }

  const bucket = db.storage.from(BUCKET);
  async function upload(photo) {
    if (!photo.path.startsWith(`${manifest.accountId}/guests/`)) throw new Error("Путь фото вне папки гостей аккаунта");
    const exists = await bucket.createSignedUrl(photo.path, 30);
    if (!exists.error) return false;
    const data = await readFile(photoFile(photo.file));
    if (data.length !== photo.size || sha256(data) !== photo.sha256) throw new Error("Фото в выгрузке изменилось после подготовки — подготовьте манифест заново");
    const r = await bucket.upload(photo.path, data, { contentType: photo.contentType, upsert: false });
    if (r.error && !/exists|duplicate/i.test(r.error.message ?? "")) throw dbError(r.error, "Фото не загрузилось");
    return !r.error;
  }

  const totals = { created: 0, enriched: 0, skipped: 0, partial: 0, notes: 0, friends: 0, reviews: 0, phoneConflicts: 0 };
  const add = (res) => {
    for (const k of Object.keys(totals)) totals[k] += Number(res?.[k] ?? 0);
  };
  async function call(rows, friends, reviews) {
    const r = await db.rpc("crm_guest_import_notion", { p_venue: venueId, p_actor: actorId, p_rows: rows, p_friends: friends, p_reviews: reviews });
    if (r.error) {
      if (String(r.error.message ?? "").includes(STALE)) {
        console.error(
          "Гость из снимка успел уйти в архив или объединиться — манифест устарел. Подготовьте манифест заново (без --apply) " +
            "и примените с новым sha256; уже применённые пакеты при повторе пропустятся.",
        );
        process.exit(2);
      }
      // 57014 — statement_timeout, 55P03 — lock_timeout: пакет ждал блокировку или считался дольше предела.
      if (r.error.code === "57014" || r.error.code === "55P03")
        throw new Error(
          `Пакет не уложился во время базы (код ${r.error.code}) — повторите с меньшим --rows-per-call; применённые пакеты пропустятся`,
        );
      throw dbError(r.error, "База не приняла пакет");
    }
    add(r.data);
    return r.data;
  }

  const batches = packBatches(manifest.rows, rowsPerCall, BYTES_PER_CALL, (r) => bytes(r.rpc));
  let uploaded = 0;
  for (const [i, batch] of batches.entries()) {
    for (const r of batch) if (r.photo && (await upload(r.photo))) uploaded += 1;
    const started = Date.now();
    const res = await call(batch.map((r) => r.rpc), [], []);
    console.log(JSON.stringify({ batch: i + 1, of: batches.length, rows: batch.length, ms: Date.now() - started, ...res }));
  }
  const { friends, reviews } = manifest;
  const pairCalls = Math.max(Math.ceil(friends.length / PAIRS_PER_CALL), Math.ceil(reviews.length / PAIRS_PER_CALL));
  for (let i = 0; i < pairCalls; i++) {
    const started = Date.now();
    const res = await call([], friends.slice(i * PAIRS_PER_CALL, (i + 1) * PAIRS_PER_CALL), reviews.slice(i * PAIRS_PER_CALL, (i + 1) * PAIRS_PER_CALL));
    console.log(JSON.stringify({ pairs: i + 1, of: pairCalls, ms: Date.now() - started, ...res }));
  }
  console.log(JSON.stringify({ applied: totals, photosUploaded: uploaded }));
}
