import { BankError, record } from "./normalize.ts";

// This is a response from the bank over authenticated TLS, not a client-supplied
// login token. Sber documents user-info as application/jwt (a compact JWS).
export function parseSberUserInfo(value: unknown): Record<string, unknown> {
  const wrapper = typeof value === "string" ? null : record(value);
  const token = typeof value === "string" ? value : wrapper?.id_token;
  if (typeof token !== "string") return record(value);
  try {
    const parts = token.trim().split(".");
    if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) throw new Error("Invalid compact JWS");
    const header = record(JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")));
    if (typeof header.alg !== "string" || header.alg.toLowerCase() === "none") throw new Error("Unsigned response");
    return record(JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")));
  } catch {
    throw new BankError("Сбер вернул неизвестный формат сведений о счетах.");
  }
}

export function assertSberIdentity(info: Record<string, unknown>, accountNumber: string, expectedInn?: string): void {
  if (expectedInn && info.inn !== expectedInn) throw new BankError("Ключ Сбера относится к другому юридическому лицу.");
  if (Array.isArray(info.accounts)) {
    if (!info.accounts.some((a) => record(a).accountNumber === accountNumber)) throw new BankError("Выбранный счёт не входит в список счетов, разрешённых Сбером.");
    return;
  }
  // Account claims depend on the granted attributes. For the own-company API,
  // confirm the legal entity instead. The subsequent statement request is the
  // bank's authoritative account-access check; nothing is activated before it.
  if (!expectedInn || !/^\d{10}$/.test(expectedInn)) throw new BankError("Для проверки Сбера заполните ИНН юридического лица счёта.");
}
