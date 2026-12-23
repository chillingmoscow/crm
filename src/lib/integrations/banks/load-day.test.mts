import assert from "node:assert/strict";
import { test } from "node:test";
import { loadBankDay, retryMinutes, type LoadedDay, type LoadPorts } from "./load-day.ts";
import { BankError, NoStatementError } from "./normalize.ts";
import type { BankCredentials } from "./types.ts";

const NOW = new Date("2026-12-23T12:00:00Z");
const statement = { operations: [], balance: "10.00", totals: { opening: null, closing: null, income: null, expense: null, income_count: null, expense_count: null } };
const sber = { provider: "sber" as const, next_day: "2026-12-20", sync_from: "2026-12-01", deep_read_on: null, verified_at: "2026-12-01T00:00:00Z", secret_expires_on: "2027-01-30" };
const fresh = { token: "t0", refreshToken: "r0", expiresAt: NOW.getTime() + 3600_000 };

function ports(log: string[], over: Partial<LoadPorts> = {}): LoadPorts {
  return {
    credentials: () => ({ token: "t0", refreshToken: "r0" }),
    refresh: async (c) => { log.push(`refresh ${c.refreshToken}`); return { ...fresh, token: "t1", refreshToken: "r1" }; },
    storeCredentials: async (c) => { log.push(`store ${c.refreshToken}`); return true; },
    newSecret: () => "new", changeSecret: async (c) => { log.push(`change ${c.clientSecret}→${c.nextSecret}`); return 40; },
    verify: async (c) => { log.push(`verify ${c.token}`); },
    fetchDay: async (c, day) => { log.push(`fetch ${c.token} ${day}`); return statement; },
    commit: async (d) => { log.push(`commit ${d.day}`); },
    skip: async (step) => { log.push(`skip → ${step.next}`); },
    now: () => NOW, ...over,
  };
}

test("новый ключ Сбера записан до следующего запроса к банку", async () => {
  const log: string[] = [];
  let r!: LoadedDay;
  await loadBankDay({ ...sber, verified_at: null }, ports(log, { commit: async (d) => { r = d; log.push(`commit ${d.day}`); } }));
  assert.deepEqual(log, ["refresh r0", "store r1", "verify t1", "fetch t1 2026-12-20", "commit 2026-12-20"]);
  assert.equal(r.final, true); assert.deepEqual(r.step, { next: "2026-12-21", complete: false, deep: false }); assert.equal(r.balanceAt, "2026-12-21T00:00:00+03:00");
});
test("запись ключа повторяется; если не вышла — банк больше не спрашиваем", async () => {
  const log: string[] = [];
  let left = 2;
  await loadBankDay(sber, ports(log, { storeCredentials: async () => { log.push("store"); return left-- <= 0; } }));
  assert.equal(log.filter((l) => l === "store").length, 3);
  const failed: string[] = [];
  await assert.rejects(loadBankDay(sber, ports(failed, { storeCredentials: async () => false })), (e: BankError) => e.kind === "temporary");
  assert.deepEqual(failed, ["refresh r0"]);
});
test("401 у Сбера: одно обновление ключа и один повтор", async () => {
  const log: string[] = [];
  let first = true;
  await loadBankDay(sber, ports(log, { credentials: () => fresh, fetchDay: async (c, day) => { log.push(`fetch ${c.token}`); if (first) { first = false; throw new BankError("x", 401); } assert.equal(day, "2026-12-20"); return statement; } }));
  assert.deepEqual(log, ["fetch t0", "refresh r0", "store r1", "fetch t1", "commit 2026-12-20"]);
  const twice: string[] = [];
  await assert.rejects(loadBankDay(sber, ports(twice, { credentials: () => fresh, fetchDay: async () => { twice.push("fetch"); throw new BankError("x", 401); } })), (e: BankError) => e.kind === "access");
  assert.deepEqual(twice, ["fetch", "refresh r0", "store r1", "fetch"]);
});
test("Т‑Банк ключи не обновляет, 401 сразу ошибка", async () => {
  const log: string[] = [];
  await assert.rejects(loadBankDay({ ...sber, provider: "tbank" }, ports(log, { fetchDay: async () => { throw new BankError("x", 401); } })));
  assert.deepEqual(log, []);
});
test("сбой чтения дня ничего не записывает", async () => {
  const log: string[] = [];
  await assert.rejects(loadBankDay({ ...sber, provider: "tbank" }, ports(log, { fetchDay: async () => { throw new BankError("x", 503); } })));
  assert.ok(!log.some((l) => l.startsWith("commit")));
});
test("сегодняшний день не считается законченным, дата в будущем читается как сегодня", async () => {
  const days: LoadedDay[] = [];
  const commit = async (d: LoadedDay) => { days.push(d); };
  await loadBankDay({ ...sber, provider: "tbank", next_day: "2026-12-25" }, ports([], { commit }));
  assert.equal(days[0].day, "2026-12-23"); assert.equal(days[0].final, false); assert.deepEqual(days[0].step, { next: "2026-12-09", complete: true, deep: true });
  // 23 декабря 21:30 UTC — в Москве уже 24-е.
  await loadBankDay({ ...sber, provider: "tbank", next_day: "2026-12-23" }, ports([], { commit, now: () => new Date("2026-12-23T21:30:00Z") }));
  assert.equal(days[1].final, true); assert.equal(days[1].step?.next, "2026-12-24");
});
test("за сегодня у банка ещё нет сводки: проход закончен, день не пишем; за прошлый день это сбой", async () => {
  const fetchDay = async () => { throw new NoStatementError("нет", 404); };
  const log: string[] = [];
  const r = await loadBankDay({ ...sber, next_day: "2026-12-23", deep_read_on: "2026-12-23" }, ports(log, { credentials: () => fresh, fetchDay }));
  assert.deepEqual(log, ["skip → 2026-12-19"]); assert.deepEqual(r, { operations: 0, step: { next: "2026-12-19", complete: true, deep: false } });
  await assert.rejects(loadBankDay(sber, ports(log, { credentials: () => fresh, fetchDay })), NoStatementError);
  assert.equal(log.length, 1);
});
test("один день отдельно: читается он, очередь не двигается", async () => {
  const days: LoadedDay[] = [];
  const r = await loadBankDay(sber, ports([], { credentials: () => fresh, commit: async (d) => { days.push(d); } }), "2026-12-02");
  assert.equal(days[0].day, "2026-12-02"); assert.equal(days[0].final, true); assert.equal(days[0].step, null); assert.equal(r.step, null);
});
test("Client secret: введённый владельцем меняется сразу, новый записан до запроса", async () => {
  const log: string[] = [], saved: unknown[] = [];
  const keys = { ...fresh, clientSecret: "old" };
  const storeCredentials: LoadPorts["storeCredentials"] = async (c, until) => { log.push("store"); saved.push([c.clientSecret, c.nextSecret, until]); return true; };
  await loadBankDay({ ...sber, verified_at: null, secret_expires_on: null }, ports(log, { credentials: () => keys, storeCredentials }));
  assert.deepEqual(log, ["verify t0", "store", "change old→new", "store", "fetch t0 2026-12-20", "commit 2026-12-20"]);
  assert.deepEqual(saved, [["old", "new", null], ["new", undefined, "2027-02-01"]]);
});
test("Client secret: меняем за 15 дней до срока, раз в сутки и только у Сбера", async () => {
  const run = async (c: object, keys: object = {}) => { const log: string[] = []; await loadBankDay({ ...sber, ...c }, ports(log, { credentials: () => ({ ...fresh, clientSecret: "old", ...keys }) })); return log.some((l) => l.startsWith("change")); };
  assert.equal(await run({ secret_expires_on: "2027-01-08" }), false);
  assert.equal(await run({ secret_expires_on: "2027-01-07" }), true);
  assert.equal(await run({ secret_expires_on: null }, { secretTriedOn: "2026-12-23" }), false);
  assert.equal(await run({ secret_expires_on: null }, { secretTriedOn: "2026-12-22" }), true);
  assert.equal(await run({ provider: "tbank", secret_expires_on: null }), false);
});
test("Client secret: банк отказал или ответ потерян — день загружен, повтор с тем же секретом", async () => {
  const log: string[] = [];
  let kept: BankCredentials | undefined;
  await loadBankDay({ ...sber, secret_expires_on: null }, ports(log, {
    credentials: () => ({ ...fresh, clientSecret: "old", nextSecret: "sent", secretTriedOn: "2026-12-22" }),
    storeCredentials: async (c) => { kept = c; return true; }, changeSecret: async (c) => { log.push(`change→${c.nextSecret}`); throw new BankError("x", 503); },
  }));
  assert.deepEqual(log, ["change→sent", "fetch t0 2026-12-20", "commit 2026-12-20"]);
  assert.deepEqual([kept?.clientSecret, kept?.nextSecret, kept?.secretTriedOn], ["old", "sent", "2026-12-23"]);
});
test("Client secret: не записался заранее — в банк не идём", async () => {
  const log: string[] = [];
  await loadBankDay({ ...sber, secret_expires_on: null }, ports(log, { credentials: () => fresh, storeCredentials: async () => false }));
  assert.ok(!log.some((l) => l.startsWith("change")));
});
test("Client secret: подошёл новый после оборванной смены — срок неизвестен", async () => {
  const until: (string | null)[] = [];
  await loadBankDay(sber, ports([], { credentials: () => ({ token: "", refreshToken: "r0", clientSecret: "old", nextSecret: "sent", secretTriedOn: "2026-12-23" }),
    refresh: async () => ({ ...fresh, clientSecret: "sent", secretTriedOn: "2026-12-23" }), storeCredentials: async (_c, d) => { until.push(d); return true; } }));
  assert.deepEqual(until, [null]);
});
test("когда пробовать снова", () => {
  assert.equal(retryMinutes(new BankError("x", 202)), 3);
  assert.equal(retryMinutes(new BankError("x", 429)), 15);
  assert.equal(retryMinutes(new BankError("x", 502)), 5);
  assert.equal(retryMinutes(new BankError("x", 403)), 60);
  assert.equal(retryMinutes(new BankError("x")), 60);
});
