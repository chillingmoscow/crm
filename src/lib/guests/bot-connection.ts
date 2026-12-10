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
const ALLOWED_START = /^(https:\/\/[^\s/@]|http:\/\/(127\.0\.0\.1|localhost)([:/]|$))/;

/** Ошибка адреса бота словами или `null`. Проверять нормализованный адрес. */
export function botBaseUrlError(url: string): string | null {
  if (!url) return "Укажите адрес бота";
  if (url.length > BOT_BASE_URL_MAX) return "Адрес бота слишком длинный";
  if (!ALLOWED_START.test(url)) return "Адрес бота должен начинаться с https://";
  if (/[\s@]/.test(url)) return "В адресе бота не должно быть «@» и пробелов";
  return null;
}
