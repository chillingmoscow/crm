import { stoppableSleep } from "../../process-stopping.ts";
import { AdeskError, normalizeAccount, normalizeOperation, normalizeRef } from "./normalize.ts";
import type { AdeskAccount, AdeskOperation, AdeskRef } from "./types.ts";

const API = "https://api.adesk.ru/v1";
const PAGE = 500;
/** Предел частоты Adesk не называет, а за превышение закрывает метод. С такой паузой история читается без отказов. */
const PAUSE_MS = 250;

type Json = Record<string, unknown>;
export type AdeskGet = (path: string, query?: Record<string, string>) => Promise<Json>;

/** Только чтение: метод всегда GET. Ключ стоит в адресе, поэтому ни адрес, ни ответ в ошибки и логи не попадают. */
export function adeskReader(token: string, pauseMs = PAUSE_MS): AdeskGet {
  return async (path, query = {}) => {
    await stoppableSleep(pauseMs);
    const url = new URL(API + path);
    url.searchParams.set("api_token", token);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    let status: number, body: Json | null;
    try {
      const res = await fetch(url, { method: "GET", signal: AbortSignal.timeout(25_000), cache: "no-store" });
      status = res.status;
      body = (await res.json().catch(() => null)) as Json | null;
    } catch {
      throw new AdeskError("Adesk не отвечает. Повторим через несколько минут.", "temporary", 3);
    }
    if (status === 401 || status === 403) throw new AdeskError("Adesk отклонил ключ доступа.", "access", 60);
    if (status === 429) throw new AdeskError("Adesk просит подождать: слишком много запросов.", "temporary", 15);
    if (status >= 500) throw new AdeskError("Adesk временно не работает. Повторим через несколько минут.", "temporary", 5);
    if (status !== 200 || !body || (body.success !== true && body.success !== "true")) throw new AdeskError(`Adesk ответил ошибкой (${status}).`, "data", 15);
    return body;
  };
}

/** Список целиком. Число строк сверяется с тем, что назвал Adesk: часть списка выглядела бы как удаления. */
async function readAll<T extends { adesk_id: number }>(get: AdeskGet, path: string, key: string, query: Record<string, string>, normalize: (raw: unknown) => T): Promise<T[]> {
  const rows: T[] = [];
  let total: number | null = null;
  for (let start = 0; ; start += PAGE) {
    const body = await get(path, { ...query, length: String(PAGE), start: String(start) });
    const page = body[key];
    if (!Array.isArray(page)) throw new AdeskError("Adesk прислал неполный список. Повторим позже.", "data", 15);
    // У статей числа строк нет: список приходит целиком.
    const named = body.recordsFiltered ?? body.recordsTotal ?? page.length;
    if (typeof named !== "number" || !Number.isSafeInteger(named) || named < 0) throw new AdeskError("Adesk прислал неполный список. Повторим позже.", "data", 15);
    if (total !== null && named !== total) throw new AdeskError("Операции в Adesk менялись во время чтения. Повторим.", "temporary", 1);
    total = named;
    for (const raw of page) rows.push(normalize(raw));
    // Страница бывает короче PAGE, хотя дальше строки есть: считаем по общему числу, а не по длине.
    if (start + PAGE >= total) break;
  }
  if (rows.length !== total || new Set(rows.map((r) => r.adesk_id)).size !== rows.length)
    throw new AdeskError("Операции в Adesk менялись во время чтения. Повторим.", "temporary", 1);
  return rows;
}

const EVERYTHING = { type: "all", status: "all" };

export const readOperations = (get: AdeskGet, from: string, to: string): Promise<AdeskOperation[]> =>
  readAll(get, "/transactions", "transactions", { ...EVERYTHING, range: "custom", range_start: from, range_end: to, date_type: "cashier" }, normalizeOperation);

export async function readOperationCount(get: AdeskGet): Promise<number> {
  const body = await get("/transactions", { ...EVERYTHING, range: "all_time", length: "1", start: "0" });
  if (typeof body.recordsFiltered !== "number") throw new AdeskError("Adesk не назвал число операций. Повторим позже.", "data", 15);
  return body.recordsFiltered;
}

export const readAccounts = (get: AdeskGet): Promise<AdeskAccount[]> => readAll(get, "/bank-accounts", "bankAccounts", {}, normalizeAccount);

export async function readRefs(get: AdeskGet): Promise<AdeskRef[]> {
  const refs = [
    await readAll(get, "/transactions/categories", "categories", {}, (r) => normalizeRef("category", r)),
    await readAll(get, "/contractors", "contractors", {}, (r) => normalizeRef("contractor", r)),
    await readAll(get, "/legal-entities", "legalEntities", {}, (r) => normalizeRef("legal_entity", r)),
    await readAll(get, "/projects", "projects", {}, (r) => normalizeRef("project", r)),
  ];
  // Статьи и юрлица есть всегда: пустой ответ — сбой, а не удаление всего справочника.
  if (!refs[0].length || !refs[2].length) throw new AdeskError("Adesk прислал пустой справочник. Повторим позже.", "data", 15);
  return refs.flat();
}
