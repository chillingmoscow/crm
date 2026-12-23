import { createPublicKey, verify, type JsonWebKey as NodeJsonWebKey } from "node:crypto";

/**
 * Проверка ID-токена «Log In With Telegram» (RS256 JWT). Ключи (JWKS) передаёт
 * вызывающий, `nowSeconds` — в секундах, как `exp` в токене. Токен, выданный больше
 * 10 минут назад, не принимаем, хотя сам он живёт дольше. `nonce` — число, выданное
 * этому браузеру перед входом (`nonce.ts`). Любое сомнение — `null`.
 */
const MAX_AGE_SECONDS = 600;

export function verifyTelegramToken(
  token: string,
  { clientId, keys, nonce, nowSeconds }: { clientId: string; keys: JsonWebKey[]; nonce: string; nowSeconds: number },
): { id: string } | null {
  if (typeof token !== "string") return null;
  const [head, body, signature, extra] = token.split(".");
  if (!clientId || !nonce || !head || !body || !signature || extra !== undefined) return null;
  try {
    const header = decode(head);
    if (header?.alg !== "RS256" || typeof header.kid !== "string") return null;
    const jwk = keys.find((key) => (key as { kid?: string }).kid === header.kid);
    if (!jwk) return null;
    const key = createPublicKey({ key: jwk as NodeJsonWebKey, format: "jwk" });
    if (key.asymmetricKeyType !== "rsa") return null;
    if (!verify("RSA-SHA256", Buffer.from(`${head}.${body}`), key, Buffer.from(signature, "base64url"))) return null;

    const claims = decode(body);
    if (claims?.iss !== "https://oauth.telegram.org") return null;
    if (typeof claims.aud !== "string" && typeof claims.aud !== "number") return null;
    if (String(claims.aud) !== clientId) return null;
    if (claims.nonce !== nonce) return null;
    if (typeof claims.exp !== "number" || !(claims.exp > nowSeconds)) return null;
    if (typeof claims.iat !== "number" || claims.iat < nowSeconds - MAX_AGE_SECONDS) return null;
    const id = typeof claims.id === "number" || typeof claims.id === "string" ? String(claims.id) : "";
    return /^[1-9]\d{0,14}$/.test(id) ? { id } : null;
  } catch {
    return null;
  }
}

function decode(part: string): Record<string, unknown> | null {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}
