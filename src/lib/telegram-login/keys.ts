import "server-only";
import { Agent, fetch as undiciFetch } from "undici";
import { fetchTelegram } from "@/lib/integrations/telegram-transport";
import { verifyTelegramToken } from "./verify";

const CONFIG_URL = "https://oauth.telegram.org/.well-known/openid-configuration";
const CACHE_MS = 60 * 60 * 1000;
/** Ключ мог смениться: если токен не сошёлся с кэшем старше минуты, перечитываем ключи. */
const RECHECK_MS = 60 * 1000;

// Как у Bot API: соединение с Telegram с сервера рвётся, ждём его недолго и повторяем.
const agent = new Agent({ connect: { timeout: 2500 } });
let cache: { keys: JsonWebKey[]; at: number } | null = null;

async function getJson(url: string): Promise<Record<string, unknown>> {
  const response = await fetchTelegram(
    async () =>
      (await undiciFetch(url, { dispatcher: agent, signal: AbortSignal.timeout(8000) })) as unknown as Response,
  );
  if (!response.ok) throw new Error("Telegram не отдал ключи для проверки входа. Попробуйте ещё раз");
  return (await response.json()) as Record<string, unknown>;
}

async function loadKeys(maxAgeMs: number): Promise<JsonWebKey[]> {
  if (cache && Date.now() - cache.at < maxAgeMs) return cache.keys;
  const { jwks_uri: url } = await getJson(CONFIG_URL);
  if (typeof url !== "string" || !url.startsWith("https://oauth.telegram.org/"))
    throw new Error("Telegram не отдал ключи для проверки входа. Попробуйте ещё раз");
  const { keys } = await getJson(url);
  if (!Array.isArray(keys) || !keys.length)
    throw new Error("Telegram не отдал ключи для проверки входа. Попробуйте ещё раз");
  cache = { keys: keys as JsonWebKey[], at: Date.now() };
  return cache.keys;
}

/** Числовой Telegram ID из токена входа, проверенного ключами Telegram, или null. */
export async function readTelegramToken(token: string, clientId: string): Promise<string | null> {
  const check = (keys: JsonWebKey[]) =>
    verifyTelegramToken(token, { clientId, keys, nowSeconds: Math.floor(Date.now() / 1000) })?.id ?? null;
  const keys = await loadKeys(CACHE_MS);
  const id = check(keys);
  if (id) return id;
  const fresh = await loadKeys(RECHECK_MS);
  return fresh === keys ? null : check(fresh);
}
