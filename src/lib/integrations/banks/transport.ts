import { request } from "node:https";
import { rootCertificates } from "node:tls";
import { randomUUID } from "node:crypto";
import { BankError } from "./normalize.ts";
import { russianTrustedRoot } from "./trusted-root.ts";
import type { BankCredentials } from "./types.ts";

// No configurable URLs, redirects, insecure TLS switches or payment methods.
const allowed = new Set(["business.tbank.ru", "fintech.sberbank.ru", "fintech-test.sberbank.ru"]);
/** Один день одного счёта, до тысячи операций на страницу. */
const MAX_ANSWER = 12 * 1024 * 1024;

export async function bankRequest(url: URL, credentials: BankCredentials, body?: URLSearchParams): Promise<unknown> {
  if (url.protocol !== "https:" || !allowed.has(url.hostname)) throw new BankError("Недопустимый адрес банка.");
  // A local developer may forward this TLS connection through the CRM server
  // whose IP is allowed by the bank. Production always connects directly.
  const tunnel = process.env.NODE_ENV === "development" && url.hostname === "business.tbank.ru"
    ? process.env.BANK_TBANK_TUNNEL_PORT : undefined;
  const tunnelPort = tunnel ? Number(tunnel) : null;
  if (tunnelPort !== null && (!Number.isInteger(tunnelPort) || tunnelPort < 1 || tunnelPort > 65535)) throw new BankError("Некорректный порт локального подключения к банку.");
  const requestId = randomUUID();
  const expectsJwt = url.pathname === "/fintech/api/ic/sso/api/v2/oauth/user-info";
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: body ? "POST" : "GET",
      ...(tunnelPort ? { hostname: "127.0.0.1", port: tunnelPort, servername: url.hostname } : {}),
      ca: [...rootCertificates, russianTrustedRoot, ...(credentials.ca ? [credentials.ca] : [])],
      ...(credentials.pfx ? { pfx: Buffer.from(credentials.pfx, "base64"), passphrase: credentials.passphrase } : {}),
      headers: {
        Accept: expectsJwt ? "application/jwt" : "application/json", Host: url.host,
        "User-Agent": "Sheerly-CRM/1.0", "X-Request-Id": requestId,
        // POST — только обмен ключей и смена секрета Сбера: ключи там в теле или в параметрах.
        ...(!body ? { Authorization: `Bearer ${credentials.token}` } : body.size ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      },
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size <= MAX_ANSWER) return void chunks.push(chunk);
        // Сначала отказ, потом обрыв: иначе раньше придёт общее «соединение прервалось».
        reject(new BankError("Ответ банка слишком большой. Загрузка остановлена."));
        req.destroy();
      });
      res.on("error", () => reject(new BankError("Соединение с банком прервалось.", 0, null, "temporary")));
      res.on("end", () => {
        const status = res.statusCode ?? 0;
        const trace = String(res.headers["x-request-id"] ?? requestId);
        if (status === 202) return reject(new BankError("Банк формирует выписку. Повторите загрузку через несколько минут.", status, trace));
        if (status < 200 || status >= 300) {
          const message = status === 401 ? "Банк отклонил ключ доступа. Обновите подключение."
            : status === 403 ? "Банк не разрешил доступ. Проверьте права на счета и выписки, IP сервера и согласие в банке."
            : status === 429 ? "Банк ограничил частоту запросов. Загрузка продолжится позже."
            : status >= 500 || status === 408 ? "Банк временно недоступен. Повторите загрузку позже."
            : `Банк не принял запрос выписки (код ${status}).`;
          // Never include request URLs, bodies or raw bank errors: they may contain credentials.
          return reject(new BankError(message, status, trace));
        }
        const response = Buffer.concat(chunks).toString("utf8");
        const contentType = String(res.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
        if (expectsJwt && contentType === "application/jwt") return resolve(response.trim());
        try { resolve(JSON.parse(response)); }
        catch { reject(new BankError("Банк вернул ответ в неизвестном формате.", status, trace)); }
      });
    });
    req.setTimeout(20000, () => req.destroy(new BankError("Банк не ответил за отведённое время.", 0, null, "temporary")));
    req.on("error", (e: Error & { code?: string }) => {
      if (e instanceof BankError) return reject(e);
      const code = e.code ?? "";
      // Корень Сбера Node берёт из самого P12: банк кладёт туда всю цепочку. Файл без неё сюда и попадёт.
      const chain = /SELF_SIGNED|UNABLE_TO|CERT_HAS_EXPIRED|ALTNAME/.test(code);
      const tls = chain || /CERT|TLS|SSL|PFX|MAC_VERIFY/.test(code);
      const message = !tls ? "Не удалось соединиться с банком."
        : chain && credentials.pfx ? "Не удалось проверить сертификат банка. Загрузите файл P12 из кабинета Сбера: в нём должна быть вся цепочка сертификатов."
        : credentials.pfx ? "Сертификат для входа в банк не подошёл. Проверьте файл P12 и пароль."
        : "Сертификат банка не прошёл проверку, ключ не отправлен. Сообщите администратору.";
      reject(new BankError(message, 0, null, tls ? "access" : "temporary"));
    });
    req.end(body?.toString());
  });
}
