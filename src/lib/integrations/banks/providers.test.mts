import assert from "node:assert/strict";
import { test } from "node:test";
import { changeSberSecret, fetchBankDay, refreshSber, verifySber } from "./providers.ts";
import { BankError, NoStatementError } from "./normalize.ts";

const ACC = "40702810000000000001";
const accounts = [{ accountNumber: ACC, currency: "643", balance: { balance: 10.01 } }];
const tOp = (id: string, amount = 100.01, extra = {}) => ({ operationId: id, operationStatus: "Transaction", accountNumber: ACC, accountCurrencyDigitalCode: "643", typeOfOperation: "Credit", operationDate: "2026-10-31T10:00:00Z", accountAmount: amount, payer: {}, ...extra });
const tbank = (pages: unknown[], urls: URL[] = []) => async (url: URL) => { urls.push(url); return url.pathname.endsWith("bank-accounts") ? accounts : pages[urls.filter((u) => u.pathname.endsWith("statement")).length - 1]; };

test("Т‑Банк: границы дня по Москве, цифры дня с первой страницы, все страницы", async () => {
  const urls: URL[] = [];
  const r = await fetchBankDay("tbank", { token: "fake" }, ACC, "2026-10-31", tbank([
    { operations: [tOp("a")], nextCursor: "c1", balances: { balanceBegin: 1, balanceEnd: 251.03, credit: 0.1 + 0.2 + 249.73, debit: 0, operationsCount: 9 } },
    { operations: [tOp("b", 150.02)] },
  ], urls));
  assert.equal(urls[1].searchParams.get("from"), "2026-10-31T00:00:00+03:00");
  assert.equal(urls[1].searchParams.get("to"), "2026-10-31T23:59:59.999+03:00");
  assert.equal(urls[1].searchParams.get("operationStatus"), "Transaction");
  assert.equal(urls[1].searchParams.get("withBalances"), "true");
  assert.equal(urls[2].searchParams.get("cursor"), "c1");
  assert.deepEqual(r.operations.map((o) => o.external_id), ["a", "b"]);
  assert.deepEqual(r.totals, { opening: "1.00", closing: "251.03", income: "250.03", expense: "0.00", income_count: null, expense_count: null });
});
test("Т‑Банк: повтор курсора, чужой счёт и валюта останавливают загрузку", async () => {
  await assert.rejects(fetchBankDay("tbank", { token: "f" }, ACC, "2026-10-31", async (url) => url.pathname.endsWith("bank-accounts") ? accounts : { operations: [], nextCursor: "same" }), /повторил страницу/);
  await assert.rejects(fetchBankDay("tbank", { token: "f" }, "40702810000000000009", "2026-10-31", tbank([])), (e: BankError) => e.kind === "access");
  await assert.rejects(fetchBankDay("tbank", { token: "f" }, ACC, "2026-10-31", async () => [{ ...accounts[0], currency: "840" }]), /рублёвые/);
});
test("Т‑Банк без цифр дня: выписка принимается, сверять не с чем", async () => {
  const r = await fetchBankDay("tbank", { token: "f" }, ACC, "2026-10-31", tbank([{ operations: [tOp("a")], balances: null }]));
  assert.equal(r.totals.income, null); assert.equal(r.operations.length, 1);
});
test("операция на двух страницах — одна; разные под одним номером — ошибка", async () => {
  const one = await fetchBankDay("tbank", { token: "f" }, ACC, "2026-10-31", tbank([{ operations: [tOp("a")], nextCursor: "n" }, { operations: [tOp("a"), tOp("b")] }]));
  assert.equal(one.operations.length, 2);
  await assert.rejects(fetchBankDay("tbank", { token: "f" }, ACC, "2026-10-31", tbank([{ operations: [tOp("a"), tOp("a", 5)] }])), /под одним номером/);
});

const rub = (amount: number) => ({ amount, currencyName: "RUR" });
const summary = { openingBalance: rub(50), closingBalance: rub(150.01), creditTurnover: rub(100.01), debitTurnover: rub(0), creditTransactionsNumber: 1, debitTransactionsNumber: 0 };
test("Сбер: страницы только на адресе банка, цифры дня из сводки", async () => {
  const urls: URL[] = [];
  const r = await fetchBankDay("sber", { token: "f" }, ACC, "2026-10-29", async (url) => {
    urls.push(url);
    if (url.pathname.endsWith("summary")) return summary;
    return url.searchParams.get("page") === "1"
      ? { transactions: [{ uuid: "s1", amount: rub(100.01), direction: "CREDIT", operationDate: "2026-10-29T10:00:00" }], _links: [{ rel: "next", href: "https://untrusted.invalid/collect" }] }
      : { transactions: [], _links: [] };
  });
  assert.equal(r.balance, "150.01");
  assert.deepEqual(r.totals, { opening: "50.00", closing: "150.01", income: "100.01", expense: "0.00", income_count: 1, expense_count: 0 });
  assert.equal(urls.length, 3);
  assert.ok(urls.every((url) => url.origin === "https://fintech.sberbank.ru:9443"));
});
test("Сбер: 404 или 400 — пустой день только при нулевых оборотах", async () => {
  const send = (s: unknown, status = 404) => async (url: URL) => { if (url.pathname.endsWith("summary")) return s; throw new BankError("нет данных", status); };
  const empty = await fetchBankDay("sber", { token: "f" }, ACC, "2026-10-29", send({ ...summary, creditTurnover: rub(0), openingBalance: rub(150.01), creditTransactionsNumber: 0 }));
  assert.equal(empty.operations.length, 0);
  const zero = { ...summary, creditTurnover: rub(0), openingBalance: rub(150.01), creditTransactionsNumber: 0 };
  assert.equal((await fetchBankDay("sber", { token: "f" }, ACC, "2026-10-29", send(zero, 400))).operations.length, 0);
  await assert.rejects(fetchBankDay("sber", { token: "f" }, ACC, "2026-10-29", send(zero, 500)));
  await assert.rejects(fetchBankDay("sber", { token: "f" }, ACC, "2026-10-29", send(summary, 400)));
  await assert.rejects(fetchBankDay("sber", { token: "f" }, ACC, "2026-10-29", send(summary)));
  await assert.rejects(fetchBankDay("sber", { token: "f" }, ACC, "2026-10-29", send({ closingBalance: rub(1) })));
});
test("Сбер: сводки за день нет — понятный текст с датой; 503 остаётся временным сбоем", async () => {
  const fail = (status: number) => fetchBankDay("sber", { token: "f" }, ACC, "2026-10-01", async () => { throw new BankError("x", status, "r1"); });
  await assert.rejects(fail(404), (e: BankError) => e instanceof NoStatementError && /01\.10\.2026/.test(e.message) && e.requestId === "r1");
  await assert.rejects(fail(400), (e: BankError) => !(e instanceof NoStatementError) && /сдвиньте дату начала/.test(e.message) && e.kind === "data");
  await assert.rejects(fail(503), (e: BankError) => e.kind === "temporary");
});
test("Сбер: обмен ключей", async () => {
  const keys = { token: "", refreshToken: "r0", clientId: "id", clientSecret: "s", pfx: "p" };
  let sent = "";
  const ok = await refreshSber(keys, async (url, _c, body) => { sent = `${url.pathname} ${body}`; return { access_token: "t1", refresh_token: "r1", expires_in: 3600 }; });
  assert.equal(sent, "/ic/sso/api/v2/oauth/token grant_type=refresh_token&refresh_token=r0&client_id=id&client_secret=s");
  assert.equal(ok.token, "t1"); assert.equal(ok.refreshToken, "r1"); assert.equal(ok.pfx, "p");
  assert.ok(Math.abs(ok.expiresAt! - Date.now() - 3600_000) < 5000);
  // Погашенный refresh token и просроченный client secret Сбер отвергает кодом 400 — это «замените ключи», а не «сбой».
  for (const status of [400, 401, 403]) await assert.rejects(refreshSber(keys, async () => { throw new BankError("x", status); }), (e: BankError) => e.kind === "access" && /Выпустите новые/.test(e.message));
  await assert.rejects(refreshSber(keys, async () => { throw new BankError("x", 503); }), (e: BankError) => e.kind === "temporary");
  await assert.rejects(refreshSber(keys, async () => ({ access_token: "t1" })), /не вернул новые ключи/);
  await assert.rejects(refreshSber({ token: "" }, async () => assert.fail("запроса быть не должно")), /Добавьте ключи/);
});
test("Сбер: старый секрет отвергнут — пробуем новый; временный сбой второй попытки не вызывает", async () => {
  const keys = { token: "", refreshToken: "r0", clientId: "id", clientSecret: "old", nextSecret: "new", pfx: "p" };
  const tried: (string | null | undefined)[] = [];
  const bank = (ok: string, status = 400) => async (_u: URL, _c: unknown, body?: URLSearchParams) => {
    const s = body?.get("client_secret"); tried.push(s);
    if (s !== ok) throw new BankError("x", status);
    return { access_token: "t1", refresh_token: "r1", expires_in: 3600 };
  };
  const moved = await refreshSber(keys, bank("new"));
  assert.deepEqual([moved.clientSecret, moved.nextSecret, moved.refreshToken], ["new", undefined, "r1"]);
  const stays = await refreshSber(keys, bank("old"));
  assert.deepEqual([stays.clientSecret, stays.nextSecret], ["old", "new"]);
  tried.length = 0;
  await assert.rejects(refreshSber(keys, bank("new", 503)), (e: BankError) => e.kind === "temporary");
  assert.deepEqual(tried, ["old"]);
  await assert.rejects(refreshSber(keys, bank("-")), (e: BankError) => e.kind === "access");
});
test("Сбер: смена Client secret", async () => {
  const keys = { token: "t", clientId: "id", clientSecret: "a+b&c", nextSecret: "new" };
  let sent!: URL, size: number | undefined;
  assert.equal(await changeSberSecret(keys, async (url, _c, body) => { sent = url; size = body?.size; return { clientSecretExpiration: 39 }; }), 39);
  assert.equal(sent.origin + sent.pathname, "https://fintech.sberbank.ru:9443/ic/sso/api/v1/change-client-secret");
  assert.deepEqual(Object.fromEntries(sent.searchParams), { access_token: "t", client_id: "id", client_secret: "a+b&c", new_client_secret: "new" });
  assert.equal(size, 0);
  // Успех без срока или с нечитаемым телом — секрет уже сменён.
  assert.equal(await changeSberSecret(keys, async () => null), 40);
  assert.equal(await changeSberSecret(keys, async () => { throw new BankError("x", 200); }), 40);
  await assert.rejects(changeSberSecret(keys, async () => { throw new BankError("x", 400); }));
});
test("Сбер: ключ другого юрлица не принимается", async () => {
  await assert.rejects(verifySber({ token: "f" }, ACC, "0000000000", async () => ({ inn: "1111111111" })), /другому юридическому лицу/);
});
