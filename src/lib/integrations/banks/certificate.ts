import { X509Certificate } from "node:crypto";
import { createSecureContext } from "node:tls";
import { BankError } from "./normalize.ts";

/**
 * До какого дня действует сертификат из P12/PFX. Заодно проверяет файл и пароль: иначе об
 * опечатке в пароле узнали бы только от банка. null — файл открылся, но срок не прочитать.
 */
export function certificateExpiry(pfx: Buffer, passphrase: string): string | null {
  let der: Buffer | null = null;
  try {
    const { context } = createSecureContext({ pfx, passphrase }) as unknown as { context: { getCertificate?: () => Buffer | null } };
    der = context.getCertificate?.() ?? null;
  } catch {
    // Текст OpenSSL не показываем: он технический и без него понятно, что проверить.
    throw new BankError("Сертификат не открылся. Проверьте файл и пароль.", 0, null, "access");
  }
  if (!der) return null;
  const time = Date.parse(new X509Certificate(der).validTo);
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : null;
}
