// Выписки банков целиком: настоящие `bankRequest`, `syncBankConnection` и `runBankStatementsStep`
// против местного TLS-сервера вместо банка и подставного PostgREST вместо базы.
// SQL проверяет supabase/tests/bank_statements.sql.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import dns from "node:dns";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadTs } from "./load-ts.mjs";

process.env.NODE_ENV = "development"; // только так адрес Т‑Банка уходит на местный порт
process.env.INTEGRATIONS_ENCRYPTION_KEY = randomBytes(32).toString("base64");
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://db.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test";

const dir = mkdtempSync(join(tmpdir(), "bank-tls-"));
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "k.pem", "-out", "c.pem", "-days", "2", "-subj", "/CN=business.tbank.ru", "-addext", "subjectAltName=DNS:business.tbank.ru"], { cwd: dir, stdio: "ignore" });
const cert = readFileSync(join(dir, "c.pem"), "utf8");
let bank = () => {};
const server = https.createServer({ key: readFileSync(join(dir, "k.pem")), cert }, (req, res) => bank(req, res));
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
process.env.BANK_TBANK_TUNNEL_PORT = String(server.address().port);

// Сбер: свой корневой сертификат, вход по P12. Корень лежит только внутри P12 — как у банка.
const ssl = (...args) => execFileSync("openssl", args, { cwd: dir, stdio: "ignore" });
ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "2", "-subj", "/CN=Test Root", "-addext", "basicConstraints=critical,CA:TRUE");
for (const [name, host] of [["srv", "fintech.sberbank.ru"], ["cli", "client.test"]]) {
  writeFileSync(join(dir, `${name}.ext`), `subjectAltName=DNS:${host}`);
  ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", `${name}.key`, "-out", `${name}.csr`, "-subj", `/CN=${host}`);
  ssl("x509", "-req", "-in", `${name}.csr`, "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-days", "2", "-extfile", `${name}.ext`, "-out", `${name}.pem`);
}
ssl("pkcs12", "-export", "-inkey", "cli.key", "-in", "cli.pem", "-certfile", "ca.pem", "-out", "full.p12", "-passout", "pass:pw");
ssl("pkcs12", "-export", "-inkey", "cli.key", "-in", "cli.pem", "-out", "bare.p12", "-passout", "pass:pw");
const file = (name) => readFileSync(join(dir, name));
const fullP12 = file("full.p12").toString("base64"), bareP12 = file("bare.p12").toString("base64");
let sber = () => {};
const sberServer = https.createServer({ key: file("srv.key"), cert: file("srv.pem"), ca: file("ca.pem"), requestCert: true, rejectUnauthorized: true }, (req, res) => sber(req, res));
await new Promise((ok) => sberServer.listen(0, "127.0.0.1", ok));
rmSync(dir, { recursive: true, force: true });
// Адрес Сбера в коде зашит вместе с портом 9443: здесь его соединения ведём на местный сервер.
const realLookup = dns.lookup;
dns.lookup = (host, options, done) => host !== "fintech.sberbank.ru" ? realLookup(host, options, done) : done(new Error("Сбер — только местный сервер"));
const agent = https.globalAgent, realCreate = agent.createConnection;
agent.createConnection = function (options, done) {
  return realCreate.call(this, options.host === "fintech.sberbank.ru" ? { ...options, host: "127.0.0.1", port: sberServer.address().port } : options, done);
};

const { bankRequest } = await loadTs("src/lib/integrations/banks/transport.ts");
const { decryptSecret, encryptSecret } = await loadTs("src/lib/integrations/crypto.ts");
const { moscowDay, shiftDay } = await loadTs("src/lib/integrations/banks/normalize.ts");
const { runBankStatementsStep, syncBankConnection } = await loadTs("src/lib/integrations/banks/sync.ts");

const answer = (status, body, headers = {}) => (_req, res) => { res.writeHead(status, { "Content-Type": "application/json", ...headers }); res.end(typeof body === "string" ? body : JSON.stringify(body)); };
const url = new URL("https://business.tbank.ru/openapi/api/v1/statement?secret=in-url");
const keys = { token: "secret-token", ca: cert };

try {
  // ── Запрос к банку ─────────────────────────────────────────────────────────
  let seen;
  bank = (req, res) => { seen = req.headers; answer(200, { ok: 1 })(req, res); };
  assert.deepEqual(await bankRequest(url, keys), { ok: 1 });
  assert.equal(seen.authorization, "Bearer secret-token");
  assert.equal(seen.host, "business.tbank.ru");
  await bankRequest(url, keys, new URLSearchParams({ a: "1" }));
  assert.equal(seen.authorization, undefined, "обмен ключей не несёт старый access token");

  for (const [status, kind, text] of [[202, "temporary", /формирует/], [400, "data", /код 400/], [401, "access", /отклонил ключ/], [403, "access", /IP сервера/], [429, "temporary", /частоту/], [503, "temporary", /временно/]]) {
    bank = answer(status, "secret-body", { "x-request-id": "trace-1" });
    await assert.rejects(bankRequest(url, keys), (e) => {
      assert.equal(e.kind, kind); assert.equal(e.status, status); assert.equal(e.requestId, "trace-1"); assert.match(e.message, text);
      assert.doesNotMatch(e.message, /secret/, "ответ, адрес и ключ в текст не попадают");
      return true;
    });
  }
  bank = answer(200, "<html>");
  await assert.rejects(bankRequest(url, keys), /неизвестном формате/);
  bank = answer(200, `"${"x".repeat(13 * 1024 * 1024)}"`);
  await assert.rejects(bankRequest(url, keys), (e) => e.kind === "data" && /слишком большой/.test(e.message));
  bank = (_req, res) => { res.writeHead(200); res.write("{"); setTimeout(() => res.destroy(), 20); };
  await assert.rejects(bankRequest(url, keys), (e) => e.kind === "temporary" && /прервалось/.test(e.message));
  // Без доверия к сертификату ключ не уходит.
  bank = () => assert.fail("запрос ушёл на непроверенный сервер");
  await assert.rejects(bankRequest(url, { token: "t" }), (e) => e.kind === "access" && /ключ не отправлен/.test(e.message));
  await assert.rejects(bankRequest(new URL("https://example.com/"), keys), /Недопустимый адрес/);
  await assert.rejects(bankRequest(new URL("http://business.tbank.ru/"), keys), /Недопустимый адрес/);

  // ── Загрузка ───────────────────────────────────────────────────────────────
  const ACC = "40702810000000000001", today = moscowDay();
  const secret = encryptSecret(JSON.stringify(keys));
  let row, account, calls, problems;
  const reset = () => {
    row = { id: "c1", account_id: "a1", bank_account_id: "b1", account_number: ACC, provider: "tbank", status: "active", sync_from: shiftDay(today, -40), next_day: shiftDay(today, -1), deep_read_on: null, verified_at: "2026-01-01T00:00:00Z",
      credentials_encrypted: secret.encrypted, credentials_iv: secret.iv, credentials_tag: secret.tag, lease_token: "l1", due: true };
    account = { account_number: ACC, currency: "RUB", deleted_at: null, legal_entity_id: "le" };
    calls = []; problems = [];
  };
  const json = (body) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  globalThis.fetch = async (input, init) => {
    const u = new URL(typeof input === "string" ? input : input.url ?? input), body = init?.body ? JSON.parse(init.body) : null;
    const name = u.pathname.replace("/rest/v1/", "").replace("rpc/", "");
    if (name === "bank_accounts") return json(account);
    if (name === "bank_statement_days") { calls.push({ name, query: Object.fromEntries(u.searchParams) }); return json(problems.map((day) => ({ day }))); }
    calls.push({ name, ...body });
    if (name === "bank_statement_claim") return json(row.due || body.p_force ? [row] : []);
    if (name === "bank_statement_commit") { if (body.p_next_day) { row.next_day = body.p_next_day; row.due = !body.p_complete; } return json(body.p_operations.length); }
    if (name === "bank_statement_advance") { row.due = !body.p_complete; return json(null); }
    if (name === "legal_entities") return json({ inn: "7700000000" });
    if (name === "bank_statement_connections") { Object.assign(row, body); return json([{ id: "c1" }]); }
    if (name === "bank_statement_fail") { if (body.p_kind) row.due = false; return json(null); }
    return assert.fail(`неожиданный запрос ${name}`);
  };
  const of = (name) => calls.filter((c) => c.name === name);
  const op = (day) => ({ operationId: `op-${day}`, operationStatus: "Transaction", accountNumber: ACC, accountCurrencyDigitalCode: "643", typeOfOperation: "Credit", operationDate: `${day}T10:00:00+03:00`, accountAmount: 5, payer: {} });
  const statement = (req, res) => req.url.includes("bank-accounts")
    ? answer(200, [{ accountNumber: ACC, currency: "643", balance: { balance: 0.1 + 0.2 } }])(req, res)
    : answer(200, { operations: [op(new URL(req.url, "https://x").searchParams.get("from").slice(0, 10))], balances: { balanceBegin: 0, balanceEnd: 5, credit: 5, debit: 0 } })(req, res);

  // Проход доходит до сегодня и раз в сутки отдельно перечитывает старые расхождения.
  reset(); bank = statement;
  problems = [shiftDay(today, -30), shiftDay(today, -20)];
  assert.deepEqual(await runBankStatementsStep(), { days: 4, operations: 4, errors: 0 });
  assert.deepEqual(of("bank_statement_commit").map((c) => [c.p_day, c.p_next_day, c.p_final, c.p_complete, c.p_deep]), [
    [shiftDay(today, -1), today, true, false, false],
    [today, shiftDay(today, -14), false, true, true],
    [shiftDay(today, -30), null, true, false, false],
    [shiftDay(today, -20), null, true, false, false],
  ]);
  const first = of("bank_statement_commit")[0];
  assert.equal(first.p_lease, "l1"); assert.equal(first.p_balance, "0.30"); assert.equal(first.p_operations[0].amount, "5.00");
  assert.deepEqual(first.p_totals, { opening: "0.00", closing: "5.00", income: "5.00", expense: "0.00", income_count: null, expense_count: null });
  const asked = of("bank_statement_days")[0].query;
  assert.equal(asked.problem, "not.is.null"); assert.equal(asked.connection_id, "eq.c1"); assert.equal(asked.order, "read_at.asc");

  // Второй проход за сутки старые дни уже не трогает.
  reset(); Object.assign(row, { next_day: today, deep_read_on: today });
  assert.deepEqual(await runBankStatementsStep(), { days: 1, operations: 1, errors: 0 });
  assert.equal(of("bank_statement_days").length, 0);

  // Сбой: день не записан, вид и срок повтора записаны, шаг не крутится по кругу.
  reset(); bank = answer(503, "");
  assert.deepEqual(await runBankStatementsStep(), { days: 0, operations: 0, errors: 1 });
  assert.equal(of("bank_statement_commit").length, 0);
  assert.deepEqual([of("bank_statement_fail")[0].p_kind, of("bank_statement_fail")[0].p_retry_minutes], ["temporary", 5]);
  reset(); bank = answer(400, "", { "x-request-id": "trace-2" });
  assert.match((await syncBankConnection()).error, /Код обращения: trace-2/);

  // Один день отдельно: сбой не меняет состояние подключения.
  reset(); bank = answer(503, "");
  assert.match((await syncBankConnection({ id: "c1", force: true, day: shiftDay(today, -30) })).error, /временно/);
  assert.equal(of("bank_statement_fail")[0].p_kind, null);

  // Номер счёта сменили после ввода ключей: банк не спрашиваем.
  reset(); account.account_number = "40702810000000000002"; bank = () => assert.fail("запрос по чужому номеру");
  assert.match((await syncBankConnection()).error, /Номер счёта .* изменился/);
  assert.equal(of("bank_statement_commit").length, 0);

  // Нечего загружать.
  reset(); row.due = false;
  assert.deepEqual(await syncBankConnection(), { idle: true });
  // ── Сбер целиком: P12, обмен ключей, проверка юрлица, выходной, «сводки ещё нет» ──
  const store = (over = {}) => {
    const e = encryptSecret(JSON.stringify({ token: "", clientId: "id", clientSecret: "client-secret", refreshToken: "r0", pfx: fullP12, passphrase: "pw", ...over }));
    Object.assign(row, { provider: "sber", verified_at: null, credentials_encrypted: e.encrypted, credentials_iv: e.iv, credentials_tag: e.tag, secret_expires_on: null });
  };
  const stored = () => JSON.parse(decryptSecret({ encrypted: row.credentials_encrypted, iv: row.credentials_iv, tag: row.credentials_tag }));
  const rub = (amount) => ({ amount, currencyName: "RUR" });
  const quiet = shiftDay(today, -1);
  let refresh = "r0", exchanges = 0, clientSecret = "client-secret", changes = 0, loseAnswer = false;
  sber = (req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; }).on("end", () => {
      const u = new URL(req.url, "https://x"), on = u.searchParams.get("statementDate");
      const send = (...a) => answer(...a)(req, res);
      if (u.pathname.endsWith("/token")) {
        const p = new URLSearchParams(body);
        if (p.get("refresh_token") !== refresh || p.get("client_secret") !== clientSecret) return send(400, { error: "invalid_grant" });
        refresh = `r${++exchanges}`;
        return send(200, { access_token: `t${exchanges}`, refresh_token: refresh, expires_in: 3600 });
      }
      if (u.pathname.endsWith("/change-client-secret")) {
        const p = u.searchParams;
        assert.equal(req.method, "POST"); assert.equal(req.headers["content-length"], "0"); assert.equal(req.headers.authorization, undefined);
        if (p.get("access_token") !== `t${exchanges}` || p.get("client_secret") !== clientSecret) return send(400, {});
        assert.equal(stored().nextSecret, p.get("new_client_secret"), "новый секрет записан до запроса");
        clientSecret = p.get("new_client_secret"); changes++;
        return loseAnswer ? res.destroy() : send(200, { clientSecretExpiration: 40 });
      }
      if (req.headers.authorization !== `Bearer t${exchanges}`) return send(401, {});
      if (u.pathname.endsWith("user-info")) {
        const part = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
        return send(200, `${part({ alg: "RS256" })}.${part({ inn: "7700000000", accounts: [{ accountNumber: ACC }] })}.c2ln`, { "Content-Type": "application/jwt" });
      }
      if (u.pathname.endsWith("summary")) {
        if (on === today) return send(404, { cause: "DATA_NOT_FOUND" });
        const income = on === quiet ? 0 : 10;
        return send(200, { openingBalance: rub(100), closingBalance: rub(100 + income), creditTurnover: rub(income), debitTurnover: rub(0), creditTransactionsNumber: income ? 1 : 0, debitTransactionsNumber: 0 });
      }
      if (on === quiet) return send(400, { cause: "WORKFLOW_FAULT" });
      send(200, { transactions: [{ uuid: `s-${on}`, amount: rub(10), direction: "CREDIT", operationDate: `${on}T10:00:00` }], _links: [] });
    });
  };
  reset(); store(); row.next_day = shiftDay(today, -2);
  assert.deepEqual(await runBankStatementsStep(), { days: 3, operations: 1, errors: 0 });
  assert.deepEqual(of("bank_statement_commit").map((c) => [c.p_day, c.p_operations.length, c.p_totals.closing]), [[shiftDay(today, -2), 1, "110.00"], [quiet, 0, "100.00"]]);
  assert.deepEqual(of("bank_statement_advance").map((c) => [c.p_next_day, c.p_balance, c.p_complete]), [[shiftDay(today, -14), null, true]], "за сегодня сводки нет: проход закончен");
  assert.equal(exchanges, 1, "живой ключ повторно не обменивается"); assert.equal(stored().refreshToken, "r1");
  // Введённый владельцем секрет сменён один раз, срок записан.
  assert.equal(changes, 1); assert.match(clientSecret, /^[0-9a-f]{48}$/);
  assert.equal(stored().clientSecret, clientSecret); assert.equal(stored().nextSecret, undefined); assert.equal(row.secret_expires_on, shiftDay(today, 40));
  // Ответ банка о смене потерян: день загружен, а следующий обмен ключей подбирает новый секрет.
  reset(); store({ clientSecret, refreshToken: refresh }); row.secret_expires_on = shiftDay(today, 3); row.next_day = quiet; loseAnswer = true;
  assert.equal((await syncBankConnection()).error, undefined);
  assert.equal(changes, 2); assert.notEqual(stored().clientSecret, clientSecret); assert.equal(stored().nextSecret, clientSecret);
  loseAnswer = false;
  const late = encryptSecret(JSON.stringify({ ...stored(), expiresAt: 0 }));
  Object.assign(row, { credentials_encrypted: late.encrypted, credentials_iv: late.iv, credentials_tag: late.tag });
  assert.equal((await syncBankConnection()).error, undefined);
  assert.equal(stored().clientSecret, clientSecret); assert.equal(stored().nextSecret, undefined); assert.equal(row.secret_expires_on, null);
  const used = exchanges;
  // Погашенный refresh token — «нет доступа», а не «сбой».
  reset(); store();
  assert.match((await syncBankConnection()).error, /не принял ключи обновления/);
  assert.equal(of("bank_statement_fail")[0].p_kind, "access");
  // P12 без цепочки: корня банка взять неоткуда, ключи не уходят.
  reset(); store({ pfx: bareP12, refreshToken: refresh, clientSecret });
  assert.match((await syncBankConnection()).error, /вся цепочка сертификатов/);
  assert.equal(exchanges, used);
  console.log("Выписки банков: запросы, загрузка и шаг — всё верно");
} finally {
  for (const s of [server, sberServer]) { s.closeAllConnections(); s.close(); }
}
