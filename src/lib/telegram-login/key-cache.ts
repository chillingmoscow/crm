/** После сбоя не ходим за ключами минуту: каждый вход ждал бы тайм-аут. */
const RETRY_MS = 60 * 1000;

/**
 * Кэш ключей Telegram. Обновить не вышло — работают прежние, даже просроченные:
 * подпись они проверяют так же, а вход не должен падать из-за связи с Telegram.
 */
export function createKeyCache({ fetchKeys, onStale, now = Date.now }: {
  fetchKeys: () => Promise<JsonWebKey[]>;
  onStale: (error: unknown) => void;
  now?: () => number;
}): (maxAgeMs: number) => Promise<JsonWebKey[]> {
  let cache: { keys: JsonWebKey[]; at: number } | null = null;
  let failedAt: number | null = null;
  return async (maxAgeMs) => {
    if (cache && now() - cache.at < maxAgeMs) return cache.keys;
    if (cache && failedAt !== null && now() - failedAt < RETRY_MS) return cache.keys;
    try {
      const keys = await fetchKeys();
      cache = { keys, at: now() };
      failedAt = null;
      return keys;
    } catch (error) {
      if (!cache) throw error;
      failedAt = now();
      onStale(error);
      return cache.keys;
    }
  };
}
