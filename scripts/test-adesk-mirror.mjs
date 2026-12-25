// Копия Adesk целиком: настоящий `runAdeskMirrorStep` против подставных Adesk и базы.
// Запись и сверку в самой базе проверяет supabase/tests/adesk_mirror.sql.
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.mjs";

process.env.ADESK_API_TOKEN = "секрет-ключа";
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://db.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test";

const LEASE = { account_id: "acc", lease_token: "lease", enabled: true, full_next: "2000-01-01", full_read_at: null };
let mirror, operations, accounts, calls, adesk, onAdesk, rpcFail, suspicious, waiting = [];
const operation = (id, dateIso, over = {}) => ({ id, isSplitted: false, amount: "10.00", dateIso, relatedDateIso: dateIso, bankAccount: { id: 5, currency: "RUR" }, type: 1, description: "", isPlanned: false, isTransfer: false, category: { id: 3 }, ...over });
const reset = () => {
  mirror = { ...LEASE }; calls = []; adesk = []; onAdesk = null; rpcFail = null; suspicious = null;
  accounts = [{ id: 5, name: "Касса", currency: "RUR", status: "open", initialAmount: "0.00", amount: "30.00", firstTransactionDate: "10.10.2026" }];
  operations = [operation(1, "2026-10-10"), operation(2, "2026-11-11"), operation(3, "2027-05-01", { isPlanned: true })];
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.host === "db.test") {
    if (url.pathname.endsWith("/adesk_refs")) {
      assert.deepEqual([url.searchParams.get("kind"), url.searchParams.get("removed_at"), url.searchParams.get("account_id")], ["eq.contractor", "is.null", "eq.acc"]);
      assert.match(url.searchParams.get("or"), /^\(requisites_at\.is\.null,and\(inn\.is\.null,requisites_at\.lt\.\d{4}-/);
      assert.match(url.searchParams.get("order"), /^requisites_tries\.asc,requisites_at\.asc\.nullsfirst,adesk_id\.asc$/);
      return json(waiting.map((adesk_id) => ({ adesk_id })));
    }
    const fn = url.pathname.split("/").at(-1), args = JSON.parse(init.body);
    calls.push({ fn, args });
    if (rpcFail === fn) return json({ message: "сбой базы" }, 500);
    if (fn === "adesk_mirror_claim") return json(mirror ? [mirror] : []);
    if (fn === "adesk_mirror_window") return json(!args.p_confirmed && suspicious === args.p_from ? -1 : args.p_operations.length);
    if (fn === "adesk_mirror_finish") return json(args.p_quiet ? true : null);
    return json(null);
  }
  assert.equal(url.host, "api.adesk.ru");
  assert.equal(init.method, "GET", "в Adesk — только чтение");
  assert.equal(url.searchParams.get("api_token"), "секрет-ключа");
  const path = url.pathname.replace("/v1", ""), q = Object.fromEntries(url.searchParams);
  delete q.api_token;
  adesk.push({ path, q });
  const special = onAdesk?.(path, q, adesk.length);
  if (special) return special;
  if (path === "/bank-accounts") return json({ success: true, recordsFiltered: accounts.length, bankAccounts: accounts });
  if (path === "/transactions/categories") return json({ success: true, categories: [{ id: 3, name: "Выручка" }] });
  if (path === "/contractors") return json({ success: true, recordsTotal: 0, recordsFiltered: 0, contractors: [] });
  if (path === "/legal-entities") return json({ success: true, recordsFiltered: 1, legalEntities: [{ id: 1, name: "ООО" }] });
  if (path === "/projects") return json({ success: true, recordsFiltered: 0, projects: [] });
  if (path === "/transactions") {
    const found = operations.filter((o) => q.range === "all_time" || (o.dateIso >= q.range_start && o.dateIso <= q.range_end));
    return json({ success: true, recordsTotal: 1, recordsFiltered: found.length, transactions: found.slice(Number(q.start), Number(q.start) + Number(q.length)) });
  }
  throw new Error(`неизвестный запрос ${path}`);
};
const logs = [];
console.error = (...a) => logs.push(a.join(" "));

const { runAdeskMirrorStep } = await loadTs("src/lib/integrations/adesk/sync.ts");
const run = (over = {}) => runAdeskMirrorStep({ pauseMs: 0, ...over });
const of = (fn) => calls.filter((c) => c.fn === fn).map((c) => c.args);
const day = (offset) => new Date(Date.now() + 3 * 3600_000 + offset * 86400_000).toISOString().slice(0, 10);

// Первое чтение: вся история окнами подряд, справочники, сверка одним концом.
reset();
let r = await run();
assert.deepEqual([r.done, r.matched], [true, true]);
const windows = of("adesk_mirror_window");
assert.deepEqual(windows.slice(0, 3).map((w) => w.p_full_next), [null, null, null], "сначала свежее");
assert.equal(windows[2].p_to, "2099-12-31");
assert.deepEqual([windows[3].p_from, windows[3].p_to, windows[3].p_full_next], ["2000-01-01", "2026-09-30", "2026-10-01"]);
assert.equal(windows.at(-1).p_full_next, windows[2].p_from, "история дошла до уже прочитанного хвоста");
assert.deepEqual([...new Set(windows.flatMap((w) => w.p_operations.map((o) => o.adesk_id)))].sort(), [1, 2, 3], "записаны все операции, плановая тоже");
assert.equal(of("adesk_mirror_refs").length, 1);
const finish = of("adesk_mirror_finish")[0];
assert.deepEqual([finish.p_total, finish.p_full, finish.p_quiet, finish.p_lease], [3, true, true, "lease"]);
assert.equal(calls.at(-1).fn, "adesk_mirror_finish");

// Обычный проход: только три свежих окна, очередь полного чтения не трогается.
reset(); mirror.full_next = null; mirror.full_read_at = new Date().toISOString();
r = await run();
assert.equal(of("adesk_mirror_window").length, 3);
assert.ok(of("adesk_mirror_window").every((w) => w.p_full_next === null));
assert.equal(of("adesk_mirror_finish")[0].p_full, false);
assert.equal(of("adesk_mirror_full").length, 0);

// Новые контрагенты: реквизиты по одному, до чтения остатков; непонятный ответ об одном проход не останавливает.
reset(); mirror.full_next = null; mirror.full_read_at = new Date().toISOString(); waiting = [7, 8, 9];
onAdesk = (path) => {
  const id = /^\/contractor\/(\d+)\/requisites$/.exec(path)?.[1];
  if (!id) return null;
  if (id === "8") return json({ success: false }, 404);
  return json({ success: true, requisites: id === "9" ? [] : [{ name: "Опечатка", inn: "7700000001" }, { name: "ООО Дом", inn: "7700000009", kpp: "770001001", bankAccountRequisites: [{ accountNumber: "40700000000000000000" }] }] });
};
r = await run();
assert.deepEqual([r.done, r.matched], [true, true]);
assert.deepEqual(of("adesk_mirror_requisites").map((a) => [a.p_lease, a.p_rows]), [["lease", [
  { adesk_id: 7, inn: "7700000009", kpp: "770001001", legal_name: "ООО Дом" },
  { adesk_id: 8, failed: true }, { adesk_id: 9, inn: null, kpp: null, legal_name: null }]]]);
assert.ok(adesk.findIndex((a) => a.path === "/bank-accounts") > adesk.findIndex((a) => a.path.startsWith("/contractor/")));
// Adesk просит подождать — это уже не один контрагент: проход остановлен.
reset(); mirror.full_next = null; mirror.full_read_at = new Date().toISOString();
onAdesk = (path) => path.startsWith("/contractor/") ? json({}, 429) : null;
await run();
assert.equal(of("adesk_mirror_fail")[0].p_kind, "temporary");
assert.equal(of("adesk_mirror_requisites").length, 0);
// Ключ отклонён целиком: попытка не засчитана, причина видна.
reset(); mirror.full_next = null; mirror.full_read_at = new Date().toISOString();
onAdesk = () => json({}, 403);
await run();
assert.equal(of("adesk_mirror_fail")[0].p_kind, "access");
assert.equal(of("adesk_mirror_requisites").length, 0);
// Adesk не отвечает про одного: прочитанное сохранено, операции загружены как обычно. Закрыты только реквизиты — попытка засчитана.
const empty = (adesk_id) => ({ adesk_id, inn: null, kpp: null, legal_name: null });
for (const [status, rest] of [[500, []], [403, [empty(9)]]]) {
  reset(); mirror.full_next = null; mirror.full_read_at = new Date().toISOString();
  onAdesk = (path) => path === "/contractor/8/requisites" ? json({}, status) : path.startsWith("/contractor/") ? json({ success: true, requisites: [] }) : null;
  r = await run();
  assert.deepEqual([r.done, r.matched, r.error], [true, true, undefined]);
  assert.deepEqual(of("adesk_mirror_requisites")[0].p_rows, [empty(7), { adesk_id: 8, failed: true }, ...rest]);
}
// Два ИНН у одного контрагента: не выбираем.
reset(); mirror.full_next = null; mirror.full_read_at = new Date().toISOString(); waiting = [7];
onAdesk = (path) => path.startsWith("/contractor/") ? json({ success: true, requisites: [{ inn: "7700000009" }, { inn: "500100732259" }] }) : null;
await run();
assert.deepEqual(of("adesk_mirror_requisites")[0].p_rows, [{ adesk_id: 7, failed: true }]);
// Пока читается вся история, реквизиты ждут.
reset(); onAdesk = (path) => { assert.ok(!path.startsWith("/contractor/")); return null; };
await run();
waiting = [];

// Прошли сутки — полное чтение начинается само.
reset(); mirror.full_next = null; mirror.full_read_at = `${day(-3)}T10:00:00Z`;
await run();
assert.equal(of("adesk_mirror_full").length, 1);
assert.equal(of("adesk_mirror_finish")[0].p_full, true);

// Продолжение с середины: прочитанное раньше не перечитывается.
reset(); mirror.full_next = "2026-11-01";
await run();
assert.equal(of("adesk_mirror_window")[3].p_from, "2026-11-01");
assert.equal(of("adesk_mirror_refs").length, 0);

// Время тика вышло — захват отпущен, сверки нет.
reset();
const realNow = Date.now; let shift = 0;
Date.now = () => realNow() + shift;
onAdesk = (path, q) => { if (path === "/transactions" && q.range_start === "2026-10-01") shift = 21_000; };
r = await run();
Date.now = realNow;
assert.equal(r.done, false);
assert.equal(calls.at(-1).fn, "adesk_mirror_release");
assert.equal(of("adesk_mirror_window").at(-1).p_full_next, "2026-11-01");

// Короткая страница при живом хвосте: дочитываем по общему числу.
const current = day(0).slice(0, 7) + "-01";
const quiet = () => { reset(); mirror.full_next = null; mirror.full_read_at = new Date().toISOString(); };
// Короче на 20 строк; следующая страница считается по отданным строкам или по запрошенным (тогда строки повторятся).
for (const back of [0, 20]) {
  quiet(); operations = Array.from({ length: 754 }, (_, i) => operation(i + 1, current));
  onAdesk = (path, q) => path === "/transactions" && q.range_start === current ? json({ success: true, recordsFiltered: 754, transactions: q.start === "0" ? operations.slice(0, 480) : operations.slice(Number(q.start) - back, Number(q.start) - back + 500) }) : null;
  r = await run();
  assert.equal(r.done, true, r.error);
  const got = of("adesk_mirror_window").find((w) => w.p_from === current).p_operations;
  assert.deepEqual([got.length, new Set(got.map((o) => o.adesk_id)).size], [754, 754]);
}
// Общее число не названо — это не «вся история на одной странице».
quiet(); operations = Array.from({ length: 754 }, (_, i) => operation(i + 1, current));
onAdesk = (path, q) => path === "/transactions" && q.range_start === current ? json({ success: true, transactions: operations.slice(0, 500) }) : null;
assert.match((await run()).error, /неполный список/);
assert.ok(!of("adesk_mirror_window").some((w) => w.p_from === current));

// Пропало больше половины окна: читаем ещё раз и пишем то, что пришло во второй раз.
quiet(); suspicious = current; operations = [operation(1, current)];
let asked = 0;
onAdesk = (path, q) => path === "/transactions" && q.range_start === current && ++asked === 1 ? json({ success: true, recordsFiltered: 0, transactions: [] }) : null;
await run();
assert.deepEqual(of("adesk_mirror_window").filter((w) => w.p_from === current).map((w) => [w.p_confirmed, w.p_operations.length]), [[false, 0], [true, 1]]);

// Непонятная старая операция: свежие месяцы записаны, в ошибке — её номер и дата.
reset(); operations.push(operation(77, "2026-10-15", { amount: "0.00" }));
r = await run();
assert.match(r.error, /Операция 77 от 15\.10\.2026/);
assert.equal(of("adesk_mirror_window").filter((w) => w.p_full_next === null).length, 3);
assert.equal(of("adesk_mirror_fail")[0].p_kind, "data");

// Adesk отвечает медленнее бюджета — за тик всё равно читается одно окно истории.
reset(); shift = 0; Date.now = () => realNow() + (shift += 30_000);
r = await run();
Date.now = realNow;
assert.equal(r.done, false);
assert.equal(of("adesk_mirror_window").filter((w) => w.p_full_next).length, 1);

// Счета не назвали дат — история идёт по месяцам, а не одним куском.
reset(); accounts[0].firstTransactionDate = null;
await run();
assert.equal(of("adesk_mirror_window")[3].p_to, "2014-12-31");

// Список неполный или с повтором — ничего не записано: иначе недостающее стало бы «удалённым».
operations = Array.from({ length: 500 }, (_, i) => operation(i + 1, current));
for (const broken of [operations.slice(0, 499), [...operations.slice(0, 499), operations[0]]]) {
  reset(); mirror.full_next = null; mirror.full_read_at = new Date().toISOString();
  operations = Array.from({ length: 500 }, (_, i) => operation(i + 1, current));
  onAdesk = (path, q) => path === "/transactions" && q.range_start === current ? json({ success: true, recordsFiltered: 500, transactions: q.start === "0" ? broken : [] }) : null;
  r = await run();
  assert.match(r.error, /неполный список/);
  assert.ok(!of("adesk_mirror_window").some((w) => w.p_from === current));
  assert.equal(of("adesk_mirror_fail")[0].p_kind, "data");
  assert.equal(of("adesk_mirror_finish").length, 0);
}

// Остаток сменился, пока читали, — сверки нет.
reset(); let reads = 0;
onAdesk = (path) => { if (path === "/bank-accounts" && ++reads === 2) accounts[0].amount = "40.00"; };
r = await run();
assert.deepEqual([of("adesk_mirror_finish")[0].p_quiet, r.matched], [false, null]);

// Отказы: вид, срок повтора; ключ и адрес нигде не видны.
for (const [answer, kind, minutes] of [[() => json({ success: false }, 401), "access", 60], [() => json({}, 429), "temporary", 15], [() => json({}, 502), "temporary", 5], [() => json({ success: false, message: "секрет-ключа" }), "data", 15], [() => new Response("<html>"), "data", 15], [() => { throw new Error("https://api.adesk.ru?api_token=секрет-ключа"); }, "temporary", 3]]) {
  reset(); onAdesk = answer;
  r = await run();
  const fail = of("adesk_mirror_fail")[0];
  assert.deepEqual([fail.p_kind, fail.p_retry_minutes, fail.p_lease], [kind, minutes, "lease"]);
  assert.ok(!JSON.stringify([r, fail]).includes("секрет"));
}
// Пустой справочник — сбой, а не удаление всех статей.
reset(); onAdesk = (path) => path === "/transactions/categories" ? json({ success: true, categories: [] }) : null;
assert.match((await run()).error, /пустой справочник/);
assert.equal(of("adesk_mirror_refs").length, 0);
// База не приняла окно — проход остановлен, дальше не читаем.
reset(); rpcFail = "adesk_mirror_window";
assert.match((await run()).error, /Не удалось сохранить/);
assert.equal(of("adesk_mirror_window").length, 1);
assert.ok(!logs.join().includes("секрет"));

// Никто не захвачен или ключа нет — в Adesk не ходим.
reset(); mirror = null;
assert.deepEqual(await run(), { idle: true });
delete process.env.ADESK_API_TOKEN; reset();
assert.deepEqual(await run(), { idle: true });
assert.equal(adesk.length + calls.length, 0);

console.log("Копия Adesk: все проверки прошли");
