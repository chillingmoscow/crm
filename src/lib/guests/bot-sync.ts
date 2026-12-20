/**
 * Синхронизация гостей с Telegram-ботом (спека 2026-12-10-guest-bot-link-design, «Контракт»
 * и «Синхронизация»). CRM сама ходит к боту за изменениями: `GET <адрес>/api/crm/guests/changes
 * ?limit=200&after=<курсор>` (на таймауте порция мельчает, см. `syncBotConnection`) с `Authorization: Bearer <ключ>`, порцию записывает база
 * (`crm_bot_apply`, миграция 522) вместе с новым курсором в одной транзакции. Сбой посреди
 * прохода оставляет курсор на последней записанной порции — следующий тик продолжит с неё.
 *
 * Адрес и ключ бота — только в `crm_bot_connections` (репозиторий публичный). В лог уходит
 * только вид сбоя (код ответа, `timeout`, `network`, `parse`), без тела ответа и без ключа.
 *
 * Модуль без `server-only` и без статического импорта admin-клиента, чтобы тесты на
 * `node:test` подменяли `fetch` и базу; admin-клиент подгружается только на сервере.
 */
import { decryptSecret } from "../integrations/crypto.ts";
import { errorText } from "../actions/error-text.ts";
import { isStopping } from "../process-stopping.ts";
import { lookup as dnsLookup } from "node:dns/promises";
import { BOT_ALLOW_LOCAL, BOT_CLAIM_STALE_MS, botBaseUrlError, isPrivateAddress } from "./bot-connection.ts";
import type { LooseDb } from "@/lib/supabase/loose";

/** Строка `public.crm_bot_connections` (читает и пишет только сервер). */
export type BotConnectionRow = {
  account_id: string;
  venue_id: string;
  bot_venue_id: number;
  base_url: string;
  key_encrypted: string;
  key_iv: string;
  key_tag: string;
  enabled: boolean;
  cursor: string | null;
  next_sync_at: string;
  sync_started_at: string | null;
  last_ok_at?: string | null;
  last_error?: string | null;
  last_error_at?: string | null;
  last_result?: unknown;
};

/**
 * Вид сбоя прохода. `key` — ключ в подключении не расшифровывается (сменили
 * `INTEGRATIONS_ENCRYPTION_KEY`), `db` — база отвергла порцию не из-за курсора, `blocked` —
 * имя бота ведёт во внутреннюю сеть (защита адреса не пустила запрос).
 */
export type BotSyncFailure =
  | "http-401"
  | `http-${number}`
  | "timeout"
  | "network"
  | "blocked"
  | "parse"
  | "cursor"
  | "key"
  | "db";

export type BotSyncResult = {
  pages: number;
  created: number;
  linked: number;
  updated: number;
  removed: number;
  skipped: number;
  failure: null | BotSyncFailure;
  /** Проход остановлен сроком, а бот обещал ещё порции: следующий — сразу в следующем тике. */
  more: boolean;
  /**
   * Для `failure: "db"` — текст для `last_error`: наш русский текст `raise exception` из
   * базы (через `errorText`) или общий `BOT_DB_FALLBACK`; в лог не идёт.
   */
  dbError: string | null;
};

export class BotSyncError extends Error {
  readonly failure: BotSyncFailure;
  constructor(failure: BotSyncFailure) {
    super(`Синхронизация с ботом: ${failure}`);
    this.name = "BotSyncError";
    this.failure = failure;
  }
}

export type BotChanges = {
  cursor: string;
  hasMore: boolean;
  guests: unknown[];
  removed: string[];
  /** Отброшенные элементы порции (не объект в `guests`, не строка и не число в `removed`). */
  skipped: number;
};

/** Порция в запросе к боту — в начале прохода. */
export const BOT_PAGE_LIMIT = 200;
/** Меньше этого порция на таймауте не мельчает. */
export const BOT_MIN_PAGE_LIMIT = 50;
/** Ожидание ответа бота на одну порцию. */
export const BOT_REQUEST_TIMEOUT_MS = 15_000;
/** Проход тика: новая порция не начинается позже этого срока от начала. */
export const BOT_SYNC_BUDGET_MS = 20_000;
/** Следующий проход подключения — через 5 минут после окончания. */
export const BOT_SYNC_INTERVAL_MS = 5 * 60_000;
/** Захват, не снятый дольше этого (процесс упал), считается брошенным (общий с настройками). */
export { BOT_CLAIM_STALE_MS };
/** Больше этого ответ бота не читаем (200 снимков по ~5 КБ — около 1 МБ): сбой `parse`. */
export const BOT_MAX_BODY_BYTES = 8 * 1024 * 1024;
/** Остаток срока, с которым новую порцию уже не начинаем. */
const MIN_REQUEST_MS = 1_000;
/** Столько же база принимает в одной порции (`crm_bot_apply`). */
const MAX_ITEMS = 1000;
/**
 * Начало текста `raise exception` в `public.crm_bot_apply` (миграция 522), когда курсор
 * подключения не равен `p_after`. Меняется там — менять и здесь.
 */
const CURSOR_MISMATCH = "Курсор бота изменился";
/** `last_error` для отказа базы с нерусским (техническим) текстом. */
export const BOT_DB_FALLBACK = "База отклонила порцию бота";

/**
 * Разбор ответа «Изменения гостей». Сбой `parse` — только неверный верхний уровень (курсор,
 * признак продолжения, массивы и их длина): один кривой элемент не губит порцию. Элемент
 * `guests` не объект и элемент `removed` не строка и не число (или пустой) отбрасываются и
 * считаются в `skipped`; число в `removed` — ключ строкой. Поля снимков проверяет база и
 * кривые снимки тоже считает пропущенными.
 */
export function parseBotChanges(json: unknown): BotChanges {
  if (!json || typeof json !== "object" || Array.isArray(json)) throw new BotSyncError("parse");
  const o = json as Record<string, unknown>;
  const { cursor, hasMore, guests, removed } = o;
  if (typeof cursor !== "string" || cursor.length < 1 || cursor.length > 200) throw new BotSyncError("parse");
  if (typeof hasMore !== "boolean") throw new BotSyncError("parse");
  if (!Array.isArray(guests) || guests.length > MAX_ITEMS) throw new BotSyncError("parse");
  if (!Array.isArray(removed) || removed.length > MAX_ITEMS) throw new BotSyncError("parse");
  const goodGuests = guests.filter((g) => !!g && typeof g === "object" && !Array.isArray(g));
  const goodRemoved: string[] = [];
  for (const r of removed) {
    const id = typeof r === "string" ? r.trim() : typeof r === "number" && Number.isSafeInteger(r) && r > 0 ? String(r) : "";
    if (id.length > 0) goodRemoved.push(id);
  }
  const skipped = guests.length - goodGuests.length + removed.length - goodRemoved.length;
  return { cursor, hasMore, guests: goodGuests, removed: goodRemoved, skipped };
}

export type BotApplyArgs = {
  account: string;
  guests: unknown[];
  removed: string[];
  after: string | null;
  cursor: string;
};
export type BotApplyCounts = Pick<BotSyncResult, "created" | "linked" | "updated" | "removed" | "skipped">;

/** Обращения к базе прохода (подменяются в тестах). Ошибка — `Error` с текстом базы. */
export type BotSyncDb = {
  apply(args: BotApplyArgs): Promise<BotApplyCounts>;
  readCursor(account: string): Promise<string | null>;
};

async function adminDb(): Promise<LooseDb> {
  const [{ createAdminClient }, { asLooseDb }] = await Promise.all([
    import("@/lib/supabase/admin"),
    import("@/lib/supabase/loose"),
  ]);
  return asLooseDb(createAdminClient());
}

function count(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function supabaseBotDb(): BotSyncDb {
  return {
    async apply(a) {
      const db = await adminDb();
      const r = await db.rpc("crm_bot_apply", {
        p_account: a.account,
        p_guests: a.guests,
        p_removed: a.removed,
        p_after: a.after,
        p_cursor: a.cursor,
      });
      if (r.error) throw new Error(r.error.message);
      const d = (r.data ?? {}) as Record<string, unknown>;
      return {
        created: count(d.created),
        linked: count(d.linked),
        updated: count(d.updated),
        removed: count(d.removed),
        skipped: count(d.skipped),
      };
    },
    async readCursor(account) {
      const db = await adminDb();
      const r = await db
        .from<{ cursor: string | null }>("crm_bot_connections")
        .select("cursor")
        .eq("account_id", account)
        .maybeSingle();
      if (r.error) throw new Error(r.error.message);
      if (!r.data) throw new Error("Подключение к боту не найдено");
      return r.data.cursor;
    },
  };
}

function emptyResult(): BotSyncResult {
  return { pages: 0, created: 0, linked: 0, updated: 0, removed: 0, skipped: 0, failure: null, more: false, dbError: null };
}

function changesUrl(baseUrl: string, after: string | null, limit: number): string {
  const base = baseUrl.replace(/\/+$/, "");
  const q = `limit=${limit}` + (after != null ? `&after=${encodeURIComponent(after)}` : "");
  return `${base}/api/crm/guests/changes?${q}`;
}

function isTimeout(e: unknown): boolean {
  const name = (e as { name?: unknown } | null)?.name;
  return name === "TimeoutError" || name === "AbortError";
}

/**
 * Тело ответа не больше `limit` байт: считаем по мере чтения и бросаем чтение, как только
 * перешли предел (`content-length` может не быть или врать) — `BotSyncError("parse")`.
 */
async function readBounded(res: Response, limit: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new BotSyncError("parse");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Разрешение имени бота перед запросом. */
const BOT_LOOKUP_TIMEOUT_MS = 5_000;
/** Разрешение имени: все адреса хоста (подменяется в тестах). */
export type BotLookup = (host: string, opts: { all: true }) => Promise<{ address: string; family: number }[]>;

/**
 * Можно ли идти к боту по этому адресу (защита от запросов CRM во внутреннюю сеть): адрес
 * проходит правило настроек (в рабочей сборке — только https), а хост — литерал или имя —
 * не ведёт ни на один внутренний адрес (`isPrivateAddress`). Вне рабочей сборки
 * `127.0.0.1`/`localhost` — локальный бот. Адрес не закрепляется за запросом (остаточный риск
 * смены DNS между проверкой и запросом принят).
 */
export async function botHostAllowed(baseUrl: string, opts: { lookup?: BotLookup; allowLocal?: boolean } = {}): Promise<boolean> {
  return (await botHostCheck(baseUrl, opts)) === "ok";
}

/**
 * То же, что `botHostAllowed`, но с причиной отказа: `blocked` — адрес или имя ведут во
 * внутреннюю сеть (или адрес не проходит правило), `unresolved` — имя не разрешилось.
 */
export async function botHostCheck(
  baseUrl: string,
  opts: { lookup?: BotLookup; allowLocal?: boolean } = {},
): Promise<"ok" | "blocked" | "unresolved"> {
  const allowLocal = opts.allowLocal ?? BOT_ALLOW_LOCAL;
  if (botBaseUrlError(baseUrl.replace(/\/+$/, ""), { allowLocal })) return "blocked";
  let host: string;
  try {
    host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return "blocked";
  }
  if (!host) return "blocked";
  if (allowLocal && (host === "127.0.0.1" || host === "localhost")) return "ok";
  if (/^[\d.]+$/.test(host) || host.includes(":")) return isPrivateAddress(host) ? "blocked" : "ok";
  let addresses: { address: string }[];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Разрешение имени не дольше 5 с: зависший DNS не держит тик.
    addresses = await Promise.race([
      (opts.lookup ?? (dnsLookup as BotLookup))(host, { all: true }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("dns timeout")), BOT_LOOKUP_TIMEOUT_MS); }),
    ]);
  } catch {
    return "unresolved";
  } finally {
    clearTimeout(timer);
  }
  if (addresses.length === 0) return "unresolved";
  return addresses.some((a) => isPrivateAddress(a.address)) ? "blocked" : "ok";
}

/** Одна порция от бота. Бросает только `BotSyncError`. */
async function fetchPage(
  fetchImpl: typeof fetch,
  baseUrl: string,
  key: string,
  after: string | null,
  limit: number,
  timeoutMs: number,
): Promise<BotChanges> {
  let res: Response;
  try {
    res = await fetchImpl(changesUrl(baseUrl, after, limit), {
      method: "GET",
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      cache: "no-store",
      // Переадресацию не выполняем: она увела бы запрос мимо проверки адреса. 3xx — `http-3xx`.
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new BotSyncError(isTimeout(e) ? "timeout" : "network");
  }
  if (res.status !== 200) {
    // Тело не читаем и не логируем; соединение отпускаем.
    await res.body?.cancel().catch(() => {});
    throw new BotSyncError(`http-${res.status}`);
  }
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > BOT_MAX_BODY_BYTES) {
    await res.body?.cancel().catch(() => {});
    throw new BotSyncError("parse");
  }
  let bytes: Uint8Array;
  try {
    bytes = await readBounded(res, BOT_MAX_BODY_BYTES);
  } catch (e) {
    if (e instanceof BotSyncError) throw e;
    throw new BotSyncError(isTimeout(e) ? "timeout" : "network");
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new BotSyncError("parse");
  }
  return parseBotChanges(json);
}

/**
 * Проход одного подключения: порции по `BOT_PAGE_LIMIT`, пока бот отвечает `hasMore` и не
 * вышел срок `deadline` (новая порция после него не начинается, запрос ограничен остатком
 * срока и 15 с) и не начинается при остановке процесса (`more: true`). Не бросает: сбой — в `failure`, записанные порции остаются в итогах.
 *
 * Потерянный ответ базы (порция записалась, а ответ не дошёл, или курсор сдвинул ручной
 * проход): `crm_bot_apply` отвергает порцию по курсору — перечитываем курсор подключения и
 * продолжаем с него, не больше одного раза на порцию; не сошёлся снова — `failure: "cursor"`.
 *
 * Медленный бот: на таймауте та же порция запрашивается ещё раз вдвое меньшей (не меньше
 * `BOT_MIN_PAGE_LIMIT`), один раз на порцию; до конца прохода остаётся меньший размер.
 * Не помогло (или мельчать некуда) — `failure: "timeout"`.
 */
export async function syncBotConnection(
  conn: BotConnectionRow,
  opts: {
    fetch?: typeof fetch;
    /** Разрешение имени бота (тесты). */
    lookup?: BotLookup;
    /** Пускать локального бота (по умолчанию — вне рабочей сборки). */
    allowLocal?: boolean;
    deadline: number;
    db?: BotSyncDb;
    now?: () => number;
    /** Процесс останавливается (SIGTERM) — новую порцию не начинаем. */
    stopping?: () => boolean;
  },
): Promise<BotSyncResult> {
  const fetchImpl = opts.fetch ?? fetch;
  const db = opts.db ?? supabaseBotDb();
  const now = opts.now ?? Date.now;
  const stopping = opts.stopping ?? isStopping;
  const result = emptyResult();
  // В лог — только вид сбоя: ни тела ответа, ни ключа, ни текста ошибки базы.
  const fail = (failure: BotSyncFailure, dbError?: unknown) => {
    result.failure = failure;
    if (failure === "db") result.dbError = errorText(dbError, BOT_DB_FALLBACK);
    console.error(`[guest-bot] синхронизация с ботом: ${failure}`);
    return result;
  };

  let key: string;
  try {
    key = decryptSecret({ encrypted: conn.key_encrypted, iv: conn.key_iv, tag: conn.key_tag });
  } catch {
    return fail("key");
  }

  let after = conn.cursor;
  let limit = BOT_PAGE_LIMIT;
  while (true) {
    let retried = false;
    let shrunk = false;
    let changes: BotChanges;
    let applied: BotApplyCounts;
    // Порция: запрос к боту и запись; при сдвинутом курсоре — один повтор с курсора базы.
    while (true) {
      const left = opts.deadline - now();
      if (left < MIN_REQUEST_MS || stopping()) {
        // Срок вышел или процесс останавливается (Docker убьёт его через 10 с после SIGTERM), а
        // бот обещал продолжение (или курсор перечитан) — дочитаем в следующем тике. Не сбой.
        result.more = true;
        return result;
      }
      // Перед каждым запросом: имя могло начать вести во внутреннюю сеть. В лог — только вид.
      // Внутренняя сеть — `blocked` (владелец увидит, что дело в адресе), не разрешилось — `network`.
      const host = await botHostCheck(conn.base_url, { lookup: opts.lookup, allowLocal: opts.allowLocal });
      if (host !== "ok") return fail(host === "blocked" ? "blocked" : "network");
      try {
        // Первая попытка порции, которую ещё можно измельчить, ждёт не дольше половины остатка:
        // иначе повтор меньшей порцией после таймаута не успел бы ничего (медленный бот падал бы
        // на таймауте каждый проход).
        const canShrink = !shrunk && limit > BOT_MIN_PAGE_LIMIT;
        const wait = Math.min(BOT_REQUEST_TIMEOUT_MS, canShrink ? Math.floor(left / 2) : left);
        changes = await fetchPage(fetchImpl, conn.base_url, key, after, limit, wait);
      } catch (e) {
        const failure = e instanceof BotSyncError ? e.failure : "network";
        if (failure === "timeout" && !shrunk && limit > BOT_MIN_PAGE_LIMIT) {
          limit = Math.max(BOT_MIN_PAGE_LIMIT, Math.floor(limit / 2));
          shrunk = true;
          continue;
        }
        return fail(failure);
      }
      try {
        applied = await db.apply({
          account: conn.account_id,
          guests: changes.guests,
          removed: changes.removed,
          after,
          cursor: changes.cursor,
        });
        break;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (!message.includes(CURSOR_MISMATCH)) return fail("db", e);
        if (retried) return fail("cursor");
        let current: string | null;
        try {
          current = await db.readCursor(conn.account_id);
        } catch (re) {
          return fail("db", re);
        }
        if (current === after) return fail("cursor");
        // Порция, ответ которой потерялся, записана, но её итоги (новых, связано, обновлено)
        // неизвестны: в итогах прохода её нет — они меньше настоящих. Гости при этом записаны.
        console.error("[guest-bot] ответ базы потерян: итоги прохода неполные");
        after = current;
        retried = true;
      }
    }
    result.pages++;
    result.created += applied.created;
    result.linked += applied.linked;
    result.updated += applied.updated;
    result.removed += applied.removed;
    result.skipped += applied.skipped + changes.skipped;
    // Бот обещает продолжение, но курсор не сдвинулся — дальше тот же ответ, ждём тика.
    const moved = changes.cursor !== after;
    after = changes.cursor;
    if (!changes.hasMore || !moved) return result;
  }
}

const CONNECTION_COLUMNS =
  "account_id,venue_id,bot_venue_id,base_url,key_encrypted,key_iv,key_tag,enabled,cursor,next_sync_at,sync_started_at,last_ok_at,last_error,last_error_at,last_result";

/**
 * Захват подключения на проход: условный `update` по `sync_started_at` (пусто или старше
 * 2 минут — прежний проход брошен) у включённого подключения, чей `next_sync_at` наступил;
 * сначала самое просроченное. С `accountId` («Обновить сейчас» в настройках) срок
 * `next_sync_at` не проверяется. Не захватили — `null`.
 */
export async function claimBotConnection(accountId?: string): Promise<BotConnectionRow | null> {
  const db = await adminDb();
  const nowIso = new Date().toISOString();
  const staleIso = new Date(Date.now() - BOT_CLAIM_STALE_MS).toISOString();
  let q = db
    .from<BotConnectionRow[]>("crm_bot_connections")
    .select(CONNECTION_COLUMNS)
    .eq("enabled", true)
    .or(`sync_started_at.is.null,sync_started_at.lt."${staleIso}"`);
  q = accountId ? q.eq("account_id", accountId) : q.lte("next_sync_at", nowIso);
  const candidates = await q.order("next_sync_at", { ascending: true }).limit(5);
  if (candidates.error) throw new Error(candidates.error.message);
  for (const row of candidates.data ?? []) {
    // Сравнить-и-записать через is/eq: PATCH с `or` и `select` на проде ломается
    // (PostgREST 12.2.12, memory prod_postgrest_patch_or_bug).
    let upd = db
      .from<BotConnectionRow[]>("crm_bot_connections")
      .update({ sync_started_at: new Date().toISOString() })
      .eq("account_id", row.account_id)
      .eq("enabled", true);
    upd = row.sync_started_at == null ? upd.is("sync_started_at", null) : upd.eq("sync_started_at", row.sync_started_at);
    const claimed = await upd.select(CONNECTION_COLUMNS);
    if (claimed.error) throw new Error(claimed.error.message);
    const got = claimed.data?.[0];
    if (got) return got;
  }
  return null;
}

/**
 * Поля подключения после прохода: следующий — через 5 минут, а если проход остановлен
 * сроком посреди журнала (`more`) — сразу (первый проход забирает всех гостей бота за
 * несколько тиков); итог в `last_result`; удача — `last_ok_at` и пустой `last_error`, сбой —
 * `last_error` (вид сбоя, для `db` — русский текст) и `last_error_at`; захват снимается.
 */
export function finishPatch(result: BotSyncResult, now: Date): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    next_sync_at: new Date(now.getTime() + (result.more ? 0 : BOT_SYNC_INTERVAL_MS)).toISOString(),
    sync_started_at: null,
    last_result: result,
  };
  if (result.failure == null) {
    patch.last_ok_at = now.toISOString();
    patch.last_error = null;
  } else {
    patch.last_error = result.failure === "db" ? (result.dbError ?? BOT_DB_FALLBACK) : result.failure;
    patch.last_error_at = now.toISOString();
  }
  return patch;
}

/**
 * Конец прохода (`finishPatch`). Пишет только свой захват (тот же `sync_started_at`):
 * перехваченный после 2 минут проход не затирается — в лог об этом одна строка.
 */
export async function finishBotConnection(
  conn: BotConnectionRow,
  result: BotSyncResult,
  db?: LooseDb,
): Promise<void> {
  const client = db ?? (await adminDb());
  let upd = client
    .from<{ account_id: string }[]>("crm_bot_connections")
    .update(finishPatch(result, new Date()))
    .eq("account_id", conn.account_id);
  upd = conn.sync_started_at == null ? upd.is("sync_started_at", null) : upd.eq("sync_started_at", conn.sync_started_at);
  const r = await upd.select("account_id");
  if (r.error) throw new Error(r.error.message);
  if (!r.data?.length) console.error("[guest-bot] итог не записан: опрос перехвачен");
}

/**
 * Шаг тика `/api/cron/sales-shifts`: одно подключение за тик (самое просроченное) —
 * захват, проход не дольше 20 с, отметка итога. Нечего делать — `null`.
 */
export async function processDueBotSync(now = Date.now()): Promise<BotSyncResult | null> {
  // Процесс уже останавливается — проход не начинаем, подключение не захватываем.
  if (isStopping()) return null;
  const conn = await claimBotConnection();
  if (!conn) return null;
  let result: BotSyncResult;
  try {
    result = await syncBotConnection(conn, { deadline: now + BOT_SYNC_BUDGET_MS });
  } catch {
    console.error("[guest-bot] проход подключения: db");
    result = { ...emptyResult(), failure: "db", dbError: BOT_DB_FALLBACK };
  }
  await finishBotConnection(conn, result);
  return result;
}
