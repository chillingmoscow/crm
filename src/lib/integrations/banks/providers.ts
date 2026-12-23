import { bankRequest } from "./transport.ts";
import { balanceMoney, BankError, controlCount, controlMoney, normalizeSber, NoStatementError, normalizeTbank, record, uniqueOperations } from "./normalize.ts";
import type { BankCredentials, BankDay, BankOperation, BankProvider } from "./types.ts";
import { assertSberIdentity, parseSberUserInfo } from "./sber-user-info.ts";

function sberUrl(path: string, params: Record<string, string> = {}) {
  const url = new URL(path, "https://fintech.sberbank.ru:9443");
  url.search = new URLSearchParams(params).toString();
  return url;
}

async function exchangeSber(c: BankCredentials, clientSecret: string, send: typeof bankRequest): Promise<BankCredentials> {
  const r = record(await send(sberUrl("/ic/sso/api/v2/oauth/token"), c, new URLSearchParams({
    grant_type: "refresh_token", refresh_token: c.refreshToken!, client_id: c.clientId!, client_secret: clientSecret,
  })));
  if (typeof r.access_token !== "string" || typeof r.refresh_token !== "string" || typeof r.expires_in !== "number") throw new BankError("Сбер не вернул новые ключи доступа.");
  return { ...c, token: r.access_token, refreshToken: r.refresh_token, expiresAt: Date.now() + r.expires_in * 1000 };
}

/** По OAuth погашенный refresh token и просроченный client secret — это 400, а не 401. */
const refused = (e: unknown): e is BankError => e instanceof BankError && [400, 401, 403].includes(e.status);

export async function refreshSber(c: BankCredentials, send: typeof bankRequest = bankRequest): Promise<BankCredentials> {
  if (!c.refreshToken || !c.clientId || !c.clientSecret || !c.pfx) throw new BankError("Добавьте ключи и транспортный сертификат Сбера.");
  try {
    try {
      return await exchangeSber(c, c.clientSecret, send);
    } catch (e) {
      // Смену секрета банк мог провести, а ответ до нас не дошёл: тогда действует уже новый.
      if (!refused(e) || !c.nextSecret) throw e;
      return { ...await exchangeSber(c, c.nextSecret, send), clientSecret: c.nextSecret, nextSecret: undefined };
    }
  } catch (e) {
    if (refused(e)) throw new BankError("Сбер не принял ключи обновления. Выпустите новые и замените их здесь.", e.status, e.requestId, "access");
    throw e;
  }
}

/** Срок секрета по документации Сбера — если банк не назвал его в ответе. */
const SECRET_DAYS = 40;

/** Меняет Client secret на `nextSecret`. Возвращает, сколько дней он действует. */
export async function changeSberSecret(c: BankCredentials, send: typeof bankRequest = bankRequest): Promise<number> {
  if (!c.clientId || !c.clientSecret || !c.nextSecret) throw new BankError("Нет ключей для смены Client secret.");
  let answer: unknown;
  try {
    answer = await send(sberUrl("/ic/sso/api/v1/change-client-secret", {
      access_token: c.token, client_id: c.clientId, client_secret: c.clientSecret, new_client_secret: c.nextSecret,
    }), c, new URLSearchParams());
  } catch (e) {
    // 200 с нечитаемым телом: секрет сменён, неизвестен только срок.
    if (!(e instanceof BankError) || e.status !== 200) throw e;
  }
  const days = (answer as { clientSecretExpiration?: unknown } | null | undefined)?.clientSecretExpiration;
  return typeof days === "number" && Number.isInteger(days) && days > 0 ? days : SECRET_DAYS;
}

/** Ключ Сбера относится к юрлицу счёта. У Т‑Банка то же проверяет список счетов в `fetchBankDay`. */
export async function verifySber(c: BankCredentials, accountNumber: string, expectedInn: string, send: typeof bankRequest = bankRequest): Promise<void> {
  assertSberIdentity(parseSberUserInfo(await send(sberUrl("/fintech/api/ic/sso/api/v2/oauth/user-info"), c)), accountNumber, expectedInn);
}

const RUBLE_CODES = ["643", "810", "RUB", "RUR"];

async function fetchTbankDay(c: BankCredentials, accountNumber: string, day: string, send: typeof bankRequest): Promise<BankDay> {
  const accounts = await send(new URL("https://business.tbank.ru/openapi/api/v4/bank-accounts"), c);
  if (!Array.isArray(accounts)) throw new BankError("Т‑Банк вернул неизвестный список счетов.");
  const account = accounts.map(record).find((a) => a.accountNumber === accountNumber);
  if (!account) throw new BankError("Выбранного счёта нет среди счетов, доступных этому токену.", 0, null, "access");
  if (!RUBLE_CODES.includes(String(account.currency))) throw new BankError("Подключение поддерживает только рублёвые счета.");
  const balance = balanceMoney(record(account.balance).balance);
  const operations: BankOperation[] = [];
  let control: Record<string, unknown> = {};
  let cursor: string | null = null;
  const seen = new Set<string>();
  for (let page = 0; page < 100; page++) {
    const url = new URL("https://business.tbank.ru/openapi/api/v1/statement");
    url.search = new URLSearchParams({
      // Входит ли `to` в промежуток, банк не пишет. С полуночью операция 00:00:00 могла бы попасть
      // в два дня сразу, поэтому берём последнюю миллисекунду суток.
      accountNumber, from: `${day}T00:00:00+03:00`, to: `${day}T23:59:59.999+03:00`, operationStatus: "Transaction", limit: "1000",
      ...(cursor ? { cursor } : { withBalances: "true" }),
    }).toString();
    const r = record(await send(url, c));
    if (!Array.isArray(r.operations)) throw new BankError("В ответе Т‑Банка отсутствует список операций.");
    if (!cursor && r.balances) control = record(r.balances);
    for (const raw of r.operations) { const op = normalizeTbank(raw, accountNumber); if (op) operations.push(op); }
    if (!r.nextCursor) return {
      operations: uniqueOperations(operations), balance,
      totals: {
        opening: controlMoney(control.balanceBegin), closing: controlMoney(control.balanceEnd),
        income: controlMoney(control.credit), expense: controlMoney(control.debit),
        // `operationsCount` не берём: банк не пишет, входят ли в него блокировки.
        income_count: null, expense_count: null,
      },
    };
    if (typeof r.nextCursor !== "string" || seen.has(r.nextCursor)) throw new BankError("Банк повторил страницу выписки. Загрузка остановлена без пропуска операций.");
    seen.add(r.nextCursor); cursor = r.nextCursor;
  }
  throw new BankError("В выписке слишком много страниц. Обратитесь к администратору.");
}

function sberAmount(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const v = record(value);
  if (v.currencyName !== "RUB" && v.currencyName !== "RUR") throw new BankError("Счёт Сбера должен быть рублёвым.");
  return controlMoney(v.amount);
}

async function fetchSberDay(c: BankCredentials, accountNumber: string, day: string, send: typeof bankRequest): Promise<BankDay> {
  const params = { accountNumber, statementDate: day };
  let answer: unknown;
  try {
    answer = await send(sberUrl("/fintech/api/v2/statement/summary", params), c);
  } catch (e) {
    // 400 — счёт на эту дату не действовал, 404 — сводки нет.
    if (!(e instanceof BankError) || (e.status !== 400 && e.status !== 404)) throw e;
    const text = `У Сбера нет выписки за ${day.split("-").reverse().join(".")}. Если счёт открыли позже, сдвиньте дату начала загрузки.`;
    throw e.status === 404 ? new NoStatementError(text, 404, e.requestId) : new BankError(text, 400, e.requestId);
  }
  const summary = record(answer);
  const closing = record(summary.closingBalance);
  if (closing.currencyName !== "RUB" && closing.currencyName !== "RUR") throw new BankError("Счёт Сбера должен быть рублёвым.");
  const balance = balanceMoney(closing.amount);
  const totals = {
    opening: sberAmount(summary.openingBalance), closing: balance,
    income: sberAmount(summary.creditTurnover), expense: sberAmount(summary.debitTurnover),
    income_count: controlCount(summary.creditTransactionsNumber), expense_count: controlCount(summary.debitTransactionsNumber),
  };
  // Пустым день считаем, только если нулевые обороты подтвердила сводка банка.
  const nothing = totals.income === "0.00" && totals.expense === "0.00" && !totals.income_count && !totals.expense_count;
  const operations: BankOperation[] = [];
  const seen = new Set<string>();
  for (let page = 1; page <= 100; page++) {
    try {
      answer = await send(sberUrl("/fintech/api/v2/statement/transactions", { ...params, page: String(page) }), c);
    } catch (e) {
      // За день без операций Сбер вместо пустого списка отвечает 404 или 400.
      if (page === 1 && nothing && e instanceof BankError && (e.status === 404 || e.status === 400)) return { operations, balance, totals };
      throw e;
    }
    const r = record(answer);
    if (!Array.isArray(r.transactions)) throw new BankError("В ответе Сбера отсутствует список операций.");
    for (const raw of r.transactions) operations.push(normalizeSber(raw));
    const links = Array.isArray(r._links) ? r._links.map(record) : [];
    const next = links.find((l) => l.rel === "next");
    if (!next) return { operations: uniqueOperations(operations), balance, totals };
    // Ссылки банка — только признак следующей страницы, запрос с ключами по ним не уходит.
    if (typeof next.href !== "string" || seen.has(next.href)) throw new BankError("Сбер повторил страницу выписки. Загрузка остановлена.");
    seen.add(next.href);
  }
  throw new BankError("В выписке слишком много страниц. Обратитесь к администратору.");
}

/** Полная выписка одного дня по Москве. Частичного результата не бывает: либо весь день, либо ошибка. */
export function fetchBankDay(provider: BankProvider, c: BankCredentials, accountNumber: string, day: string, send: typeof bankRequest = bankRequest): Promise<BankDay> {
  return provider === "tbank" ? fetchTbankDay(c, accountNumber, day, send) : fetchSberDay(c, accountNumber, day, send);
}
