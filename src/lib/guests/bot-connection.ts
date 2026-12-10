/**
 * Подключение «Telegram-бот гостей» в настройках интеграций: тексты состояния опроса и
 * проверка адреса бота. Чистые функции — без сервера и базы (тесты на `node:test`).
 */

/**
 * `crm_bot_connections.last_error` словами. Там лежит вид сбоя прохода (`BotSyncFailure`
 * из `bot-sync.ts`), а для сбоя базы (`db`) — уже готовый русский текст: его показываем как есть.
 */
export function botSyncErrorText(lastError: string | null | undefined): string | null {
  if (!lastError) return null;
  if (lastError === "http-401") return "Бот не пустил: проверьте ключ";
  const http = /^http-(\d{3})$/.exec(lastError);
  if (http) return `Бот ответил ошибкой ${http[1]}`;
  switch (lastError) {
    case "timeout":
    case "network":
      return "Бот не отвечает";
    case "blocked":
      return "Адрес бота ведёт во внутреннюю сеть";
    case "parse":
      return "Бот ответил непонятно";
    case "cursor":
      return "Опрос пересёкся с другим — повторится сам";
    case "key":
      return "Ключ не читается: сохраните ключ заново";
    default:
      return lastError;
  }
}

/**
 * Статус подключения на карточке и в шапке: нет строки — «Не настроено», выключено —
 * «Выключено», есть ошибка — «Требует внимания», ещё не было ни удачи, ни ошибки —
 * «Ждёт первого опроса», иначе — «Работает». `lastError` — сырой `last_error` или текст.
 */
export function botStatus(c: { enabled: boolean; lastOkAt: string | null; lastError: string | null } | null):
  { label: string; tone: "success" | "warning" | "neutral" } {
  if (!c) return { label: "Не настроено", tone: "neutral" };
  if (!c.enabled) return { label: "Выключено", tone: "neutral" };
  if (c.lastError) return { label: "Требует внимания", tone: "warning" };
  if (!c.lastOkAt) return { label: "Ждёт первого опроса", tone: "neutral" };
  return { label: "Работает", tone: "success" };
}

export type BotResultSummary = { created: number; linked: number; updated: number; more: boolean };

function count(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

/** Итоги последнего прохода из `last_result` (jsonb): новых, связано, обновлено. */
export function botResultSummary(raw: unknown): BotResultSummary | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  return { created: count(o.created), linked: count(o.linked), updated: count(o.updated), more: o.more === true };
}

/** Пробелы по краям и хвостовые «/» убираем: адрес склеивается с путём API бота. */
export function normalizeBotBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

/** Предел длины и правило адреса — как check `crm_bot_connections_base_url_check` (миграция 522). */
export const BOT_BASE_URL_MAX = 500;
const HTTPS_START = /^https:\/\/[^\s/@]/;
const LOCAL_START = /^http:\/\/(127\.0\.0\.1|localhost)([:/]|$)/;

/**
 * Локальный бот (`http://127.0.0.1`, `http://localhost`) — только вне рабочей сборки: на
 * сервере такой адрес вёл бы запрос CRM к её же внутренним службам.
 */
export const BOT_ALLOW_LOCAL = process.env.NODE_ENV !== "production";

/** Ошибка адреса бота словами или `null`. Проверять нормализованный адрес. */
export function botBaseUrlError(url: string, opts: { allowLocal?: boolean } = {}): string | null {
  const allowLocal = opts.allowLocal ?? BOT_ALLOW_LOCAL;
  if (!url) return "Укажите адрес бота";
  if (url.length > BOT_BASE_URL_MAX) return "Адрес бота слишком длинный";
  if (!HTTPS_START.test(url) && !(allowLocal && LOCAL_START.test(url))) return "Адрес бота должен начинаться с https://";
  if (/[\s@]/.test(url)) return "В адресе бота не должно быть «@» и пробелов";
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return "Адрес бота должен начинаться с https://";
  }
  // Литерал IP внутренней сети (URL сам приводит 2130706433 к 127.0.0.1). Имена проверяет
  // проход перед запросом (`botHostAllowed`); локальный бот вне рабочей сборки — по http.
  const literal = /^[\d.]+$/.test(host) || host.includes(":");
  const localBot = allowLocal && LOCAL_START.test(url);
  if (literal && !localBot && isPrivateAddress(host)) return "Адрес бота ведёт во внутреннюю сеть";
  return null;
}

function v4Octets(ip: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.every((n) => n <= 255) ? o : null;
}

function privateV4([a, b, c]: number[]): boolean {
  return a === 0 || a === 10 || a === 127 || a >= 224 // 0/8, 10/8, loopback, multicast и резерв
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127) // 100.64/10 (CGNAT)
    || (a === 198 && (b === 18 || b === 19)) // 198.18/15 (стенды и замеры)
    || (a === 192 && b === 0 && c === 0); // 192.0.0/24 (служебные IETF)
}

/** IPv6 в восемь 16-битных групп (с IPv4 в хвосте); не адрес — null. */
function v6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const tail = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  let extra: number[] = [];
  if (tail) {
    const o = v4Octets(tail[2]);
    if (!o) return null;
    extra = [(o[0] << 8) | o[1], (o[2] << 8) | o[3]];
    s = tail[1].endsWith("::") ? tail[1] : tail[1].slice(0, -1);
  }
  const parts = s.split("::");
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(":") : [];
  const rest = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  if ([...head, ...rest].some((h) => !/^[0-9a-f]{1,4}$/.test(h))) return null;
  const known = head.length + rest.length + extra.length;
  if (parts.length === 1 ? known !== 8 : known > 7) return null;
  const zeros = Array(8 - known).fill(0);
  return [...head.map((h) => parseInt(h, 16)), ...zeros, ...rest.map((h) => parseInt(h, 16)), ...extra];
}

/**
 * Адрес внутренней сети: loopback, 0/8, 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10,
 * 198.18/15, 192.0.0/24, multicast; IPv6 `::`, `::1`, fc00::/7, fe80::/10, ff00::/8 и IPv4 внутри IPv6 (::ffff:…,
 * ::a.b.c.d, 64:ff9b::/96, 6to4 2002::/16) по правилу IPv4. Не адрес (имя, мусор) — тоже `true`: такое к боту не пускаем.
 */
export function isPrivateAddress(raw: string): boolean {
  const ip = raw.replace(/^\[|\]$/g, "");
  const v4 = v4Octets(ip);
  if (v4) return privateV4(v4);
  const g = v6Groups(ip);
  if (!g) return true;
  const embedded = [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255];
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    // ::ffff:a.b.c.d и ::a.b.c.d; сюда же попадают :: и ::1.
    return g[5] === 0 && g[6] === 0 && g[7] <= 1 ? true : privateV4(embedded);
  }
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return privateV4(embedded);
  // 6to4 (2002::/16): IPv4 во второй и третьей группах.
  if (g[0] === 0x2002) return privateV4([g[1] >> 8, g[1] & 255, g[2] >> 8, g[2] & 255]);
  // fc00::/7 (локальные), fe80::/10 (канальные), ff00::/8 (multicast).
  return (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xff00) === 0xff00;
}

/** Захват прохода, не снятый дольше этого (процесс упал), считается брошенным. */
export const BOT_CLAIM_STALE_MS = 2 * 60_000;

export type BotSavedRow = { base_url: string; venue_id: string; bot_venue_id: number; sync_started_at: string | null };
export type BotSaveNext = { baseUrl: string; venueId: string; botVenueId: number; keyChanged: boolean };

/**
 * Что делает сохранение подключения. Другой адрес или заведения — курсор с начала (курсор
 * прежнего бота к новому не относится). Новый ключ или адрес — прежняя ошибка опроса
 * снимается (она о старом ключе или адресе). Ни то, ни другое — не посреди опроса: его порция
 * записалась бы поверх сброса, а итог — с ошибкой старого ключа; снимать захват нельзя (рядом
 * запустился бы второй проход того же бота) — отказ, пока захват свежий. `guarded` —
 * сохранение сравнивает `sync_started_at` с прочитанным (опрос мог начаться после чтения).
 */
export type BotSavePlan = { resetCursor: boolean; clearError: boolean; guarded: boolean };

export function planBotSave(old: BotSavedRow | null, next: BotSaveNext, now: number, staleMs = BOT_CLAIM_STALE_MS):
  { error: string } | BotSavePlan {
  if (!old) return { resetCursor: false, clearError: true, guarded: false };
  const urlChanged = old.base_url !== next.baseUrl;
  const resetCursor = urlChanged || old.venue_id !== next.venueId || old.bot_venue_id !== next.botVenueId;
  const clearError = urlChanged || next.keyChanged;
  const guarded = resetCursor || clearError;
  const started = old.sync_started_at ? Date.parse(old.sync_started_at) : NaN;
  if (guarded && Number.isFinite(started) && now - started < staleMs) return { error: "Идёт опрос бота — сохраните через минуту" };
  return { resetCursor, clearError, guarded };
}

/** Поля сохранения, которые следуют из плана (вдобавок к адресу, ключу и заведениям). */
export function botSavePatch(plan: BotSavePlan): Record<string, null> {
  return {
    ...(plan.resetCursor ? { cursor: null } : {}),
    ...(plan.clearError ? { last_error: null, last_error_at: null } : {}),
  };
}

/** Отказ «Загрузить заново», пока идёт опрос (и когда захват перехватили после чтения). */
export const BOT_BUSY_TEXT = "Идёт опрос бота — попробуйте через минуту";

/**
 * «Загрузить заново»: курсор с начала журнала бота и опрос в ближайший тик. Бот отдаст всех
 * гостей снова, база узнает их по ключу бота — новых карточек не будет. Посреди опроса нельзя:
 * его порция записалась бы поверх сброса — отказ, пока захват свежий (как у сохранения).
 */
export function planBotResync(
  row: { enabled: boolean; sync_started_at: string | null } | null,
  now: number,
  staleMs = BOT_CLAIM_STALE_MS,
): { error: string } | { patch: Record<string, unknown> } {
  if (!row) return { error: "Сначала подключите бота" };
  if (!row.enabled) return { error: "Опрос бота выключен" };
  const started = row.sync_started_at ? Date.parse(row.sync_started_at) : NaN;
  if (Number.isFinite(started) && now - started < staleMs) return { error: BOT_BUSY_TEXT };
  const at = new Date(now).toISOString();
  return { patch: { cursor: null, next_sync_at: at, updated_at: at } };
}
