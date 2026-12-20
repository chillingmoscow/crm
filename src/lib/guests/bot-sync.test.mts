import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { encryptSecret } from "../integrations/crypto.ts";
import {
  BOT_DB_FALLBACK,
  BOT_MAX_BODY_BYTES,
  BotSyncError,
  botHostAllowed,
  botHostCheck,
  finishBotConnection,
  finishPatch,
  parseBotChanges,
  syncBotConnection,
  type BotApplyArgs,
  type BotConnectionRow,
  type BotLookup,
  type BotSyncDb,
  type BotSyncResult,
} from "./bot-sync.ts";

const KEY = "sync-key-very-secret-123";

beforeEach(() => {
  process.env.INTEGRATIONS_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
});

function conn(cursor: string | null = null): BotConnectionRow {
  const k = encryptSecret(KEY);
  return {
    account_id: "acc-1",
    venue_id: "venue-1",
    bot_venue_id: 1,
    base_url: "https://bot.example.test/",
    key_encrypted: k.encrypted,
    key_iv: k.iv,
    key_tag: k.tag,
    enabled: true,
    cursor,
    next_sync_at: "2026-12-10T10:00:00Z",
    sync_started_at: "2026-12-10T10:00:01Z",
  };
}

type Call = { url: string; auth: string | null };

/** DNS-заглушка: имя бота ведёт на внешний адрес. */
const publicLookup: BotLookup = async () => [{ address: "93.184.216.34", family: 4 }];

/** Бот-заглушка: отдаёт ответы по очереди и пишет адреса и заголовки запросов. */
function botFetch(responses: (() => Response | Promise<Response>)[], calls: Call[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({ url: String(input), auth: headers.get("authorization") });
    const next = responses.shift();
    if (!next) throw new Error("лишний запрос");
    return next();
  }) as typeof fetch;
}

function page(cursor: string, hasMore: boolean, guests: unknown[] = [], removed: string[] = []) {
  return () => new Response(JSON.stringify({ cursor, hasMore, guests, removed }), { status: 200 });
}

/** База-заглушка: курсор подключения и порции, которые до неё дошли. */
function fakeDb(start: string | null) {
  const state = { cursor: start, applied: [] as BotApplyArgs[] };
  const db: BotSyncDb = {
    async apply(args) {
      if (state.cursor !== args.after) throw new Error("Курсор бота изменился — порция пропущена");
      state.applied.push(args);
      state.cursor = args.cursor;
      return { created: args.guests.length, linked: 0, updated: 0, removed: args.removed.length, skipped: 0 };
    },
    async readCursor() {
      return state.cursor;
    },
  };
  return { state, db };
}

const far = () => Date.now() + 60_000;

test("parseBotChanges: верная порция", () => {
  const r = parseBotChanges({ cursor: "12", hasMore: true, guests: [{ botId: "1" }], removed: ["5"], extra: 1 });
  assert.deepEqual(r, { cursor: "12", hasMore: true, guests: [{ botId: "1" }], removed: ["5"], skipped: 0 });
});

test("parseBotChanges: кривой элемент отбрасывается и считается, порция цела", () => {
  const r = parseBotChanges({
    cursor: "3",
    hasMore: false,
    guests: [{ botId: "1" }, null, "x", [1], 5, { botId: "2" }],
    removed: ["7", 8, "", null, {}, true, ["9"]],
  });
  assert.deepEqual(r, { cursor: "3", hasMore: false, guests: [{ botId: "1" }, { botId: "2" }], removed: ["7", "8"], skipped: 9 });
});

test("отброшенные элементы порции — в skipped итога прохода", async () => {
  const { state, db } = fakeDb(null);
  const fetch = botFetch([page("1", false, [{ botId: "1" }, null] as unknown[], [5, null] as unknown as string[])], []);
  const r = await syncBotConnection(conn(null), { fetch, db, lookup: publicLookup, deadline: far() });
  assert.equal(r.failure, null);
  assert.equal(r.skipped, 2);
  assert.deepEqual(state.applied[0].guests, [{ botId: "1" }]);
  assert.deepEqual(state.applied[0].removed, ["5"]);
});

test("parseBotChanges: мусор — BotSyncError('parse')", () => {
  const bad: unknown[] = [
    null,
    "x",
    [],
    { cursor: "", hasMore: false, guests: [], removed: [] },
    { cursor: 12, hasMore: false, guests: [], removed: [] },
    { cursor: "1", hasMore: "no", guests: [], removed: [] },
    { cursor: "1", hasMore: false, guests: {}, removed: [] },
    { cursor: "1", hasMore: false, guests: [], removed: "5" },
    { cursor: "1", hasMore: false, guests: [] },
    { cursor: "x".repeat(201), hasMore: false, guests: [], removed: [] },
    { cursor: "1", hasMore: false, guests: Array(1001).fill({}), removed: [] },
    { cursor: "1", hasMore: false, guests: [], removed: Array(1001).fill("1") },
  ];
  for (const b of bad) {
    assert.throws(
      () => parseBotChanges(b),
      (e: unknown) => e instanceof BotSyncError && e.failure === "parse",
      JSON.stringify(b)?.slice(0, 60),
    );
  }
});

test("порции идут, пока hasMore; after — из курсора подключения, через encodeURIComponent", async () => {
  const calls: Call[] = [];
  const { state, db } = fakeDb("a b&c");
  const fetch = botFetch(
    [page("p 1", true, [{ botId: "1" }]), page("p2", true, [{ botId: "2" }], ["9"]), page("p3", false)],
    calls,
  );
  const r = await syncBotConnection(conn("a b&c"), { fetch, db, lookup: publicLookup, deadline: far() });
  assert.deepEqual(r, { pages: 3, created: 2, linked: 0, updated: 0, removed: 1, skipped: 0, failure: null, more: false, dbError: null });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, "https://bot.example.test/api/crm/guests/changes?limit=200&after=a%20b%26c");
  assert.equal(calls[1].url, "https://bot.example.test/api/crm/guests/changes?limit=200&after=p%201");
  assert.equal(calls[2].url, "https://bot.example.test/api/crm/guests/changes?limit=200&after=p2");
  assert.equal(state.cursor, "p3");
  assert.deepEqual(
    state.applied.map((a) => [a.after, a.cursor]),
    [["a b&c", "p 1"], ["p 1", "p2"], ["p2", "p3"]],
  );
  for (const c of calls) assert.equal(c.auth, `Bearer ${KEY}`);
});

test("без курсора — с начала журнала, after не передаётся", async () => {
  const calls: Call[] = [];
  const { state, db } = fakeDb(null);
  const r = await syncBotConnection(conn(null), { fetch: botFetch([page("7", false)], calls), db, lookup: publicLookup, deadline: far() });
  assert.equal(r.failure, null);
  assert.equal(calls[0].url, "https://bot.example.test/api/crm/guests/changes?limit=200");
  assert.equal(state.applied[0].after, null);
  assert.equal(state.cursor, "7");
});

test("не дольше срока: после дедлайна новая порция не начинается", async () => {
  const calls: Call[] = [];
  const { db } = fakeDb(null);
  let now = 1_000;
  const fetch = botFetch(
    [
      () => {
        now += 25_000; // порция «заняла» 25 с — срок 20 с позади
        return page("1", true)();
      },
      page("2", false),
    ],
    calls,
  );
  const r = await syncBotConnection(conn(null), { fetch, db, lookup: publicLookup, deadline: 1_000 + 20_000, now: () => now });
  assert.equal(r.pages, 1);
  assert.equal(r.failure, null);
  assert.equal(r.more, true);
  assert.equal(calls.length, 1);
});

test("401 → http-401, курсор не трогается, ключа нет в сообщениях", async () => {
  const calls: Call[] = [];
  const { state, db } = fakeDb("c0");
  const logs: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  try {
    const r = await syncBotConnection(conn("c0"), {
      fetch: botFetch([() => new Response(`bad key ${KEY}`, { status: 401 })], calls),
      db,
      lookup: publicLookup, deadline: far(),
    });
    assert.equal(r.failure, "http-401");
    assert.equal(r.pages, 0);
  } finally {
    console.error = orig;
  }
  assert.equal(state.cursor, "c0");
  assert.equal(state.applied.length, 0);
  for (const l of logs) assert.ok(!l.includes(KEY), l);
});

test("500 посреди прохода: записанные порции целы, курсор на последней удачной", async () => {
  const { state, db } = fakeDb(null);
  const r = await syncBotConnection(conn(null), {
    fetch: botFetch([page("1", true, [{ botId: "1" }]), () => new Response("oops", { status: 500 })], []),
    db,
    lookup: publicLookup, deadline: far(),
  });
  assert.equal(r.failure, "http-500");
  assert.equal(r.pages, 1);
  assert.equal(r.created, 1);
  assert.equal(state.cursor, "1");
});

test("мусор в ответе → parse; не JSON → parse", async () => {
  for (const body of ["<html>", JSON.stringify({ cursor: "1" })]) {
    const { state, db } = fakeDb("c");
    const r = await syncBotConnection(conn("c"), {
      fetch: botFetch([() => new Response(body, { status: 200 })], []),
      db,
      lookup: publicLookup, deadline: far(),
    });
    assert.equal(r.failure, "parse");
    assert.equal(state.cursor, "c");
  }
});

test("сбой сети и обрыв ответа → network, таймаут → timeout; ключа нет в логе", async () => {
  const logs: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  try {
    const net = await syncBotConnection(conn(null), {
      fetch: botFetch([() => Promise.reject(new TypeError(`fetch failed ${KEY}`))], []),
      db: fakeDb(null).db,
      lookup: publicLookup, deadline: far(),
    });
    assert.equal(net.failure, "network");
    // Тело оборвалось посреди чтения (не таймаут) — тоже network, не parse.
    const cut = await syncBotConnection(conn(null), {
      fetch: botFetch(
        [
          () =>
            new Response(
              new ReadableStream({
                start(ctl) {
                  ctl.enqueue(new TextEncoder().encode('{"cursor":"1",'));
                  ctl.error(new TypeError(`terminated ${KEY}`));
                },
              }),
              { status: 200 },
            ),
        ],
        [],
      ),
      db: fakeDb(null).db,
      lookup: publicLookup, deadline: far(),
    });
    assert.equal(cut.failure, "network");
    // Таймаут повторяется меньшей порцией; не помог и он — timeout.
    const timedOut = () => Promise.reject(new DOMException("timed out", "TimeoutError"));
    const slow = await syncBotConnection(conn(null), {
      fetch: botFetch([timedOut, timedOut], []),
      db: fakeDb(null).db,
      lookup: publicLookup, deadline: far(),
    });
    assert.equal(slow.failure, "timeout");
    const aborted = await syncBotConnection(conn(null), {
      fetch: botFetch([() => Promise.reject(new DOMException("aborted", "AbortError")), timedOut], []),
      db: fakeDb(null).db,
      lookup: publicLookup, deadline: far(),
    });
    assert.equal(aborted.failure, "timeout");
  } finally {
    console.error = orig;
  }
  for (const l of logs) assert.ok(!l.includes(KEY), l);
});

test("таймаут: та же порция вдвое меньше, меньший размер — до конца прохода", async () => {
  const calls: Call[] = [];
  const { state, db } = fakeDb("c");
  const timedOut = () => Promise.reject(new DOMException("timed out", "TimeoutError"));
  const fetch = botFetch([timedOut, page("d", true, [{ botId: "1" }]), page("e", false)], calls);
  const r = await syncBotConnection(conn("c"), { fetch, db, lookup: publicLookup, deadline: far() });
  assert.equal(r.failure, null);
  assert.equal(r.pages, 2);
  assert.deepEqual(
    calls.map((c) => c.url),
    [
      "https://bot.example.test/api/crm/guests/changes?limit=200&after=c",
      "https://bot.example.test/api/crm/guests/changes?limit=100&after=c",
      "https://bot.example.test/api/crm/guests/changes?limit=100&after=d",
    ],
  );
  assert.equal(state.cursor, "e");
});

test("таймаут: следующая порция мельчает снова, но не меньше 50 — там таймаут уже сбой", async () => {
  const calls: Call[] = [];
  const { state, db } = fakeDb(null);
  const timedOut = () => Promise.reject(new DOMException("timed out", "TimeoutError"));
  const fetch = botFetch([timedOut, page("1", true), timedOut, page("2", true), timedOut], calls);
  const r = await syncBotConnection(conn(null), { fetch, db, lookup: publicLookup, deadline: far() });
  // Порция 1: 200 → 100; порция 2: 100 → 50; порция 3: на 50 мельчать некуда — сбой.
  assert.deepEqual(calls.map((c) => new URL(c.url).searchParams.get("limit")), ["200", "100", "100", "50", "50"]);
  assert.equal(r.failure, "timeout");
  assert.equal(r.pages, 2);
  assert.equal(state.cursor, "2");
});

test("таймаут после неудачного повтора — сбой timeout, курсор на месте", async () => {
  const calls: Call[] = [];
  const { state, db } = fakeDb("c");
  const timedOut = () => Promise.reject(new DOMException("timed out", "TimeoutError"));
  const r = await syncBotConnection(conn("c"), { fetch: botFetch([timedOut, timedOut], calls), db, lookup: publicLookup, deadline: far() });
  assert.equal(r.failure, "timeout");
  assert.deepEqual(calls.map((c) => new URL(c.url).searchParams.get("limit")), ["200", "100"]);
  assert.equal(state.cursor, "c");
});

test("запрос ограничен сигналом с таймаутом", async () => {
  let signal: AbortSignal | null | undefined;
  const fetch = (async (_: RequestInfo | URL, init?: RequestInit) => {
    signal = init?.signal;
    return page("1", false)();
  }) as typeof fetch;
  await syncBotConnection(conn(null), { fetch, db: fakeDb(null).db, lookup: publicLookup, deadline: far() });
  assert.ok(signal instanceof AbortSignal);
});

test("потерянный ответ: курсор уже сдвинут — перечитываем и продолжаем с него", async () => {
  const calls: Call[] = [];
  const { state, db } = fakeDb("c5"); // в базе уже c5, а подключение прочитано со старым c4
  const r = await syncBotConnection(conn("c4"), {
    fetch: botFetch([page("c5", true, [{ botId: "1" }]), page("c6", false, [{ botId: "2" }])], calls),
    db,
    lookup: publicLookup, deadline: far(),
  });
  assert.equal(r.failure, null);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].url.endsWith("after=c5"));
  assert.equal(state.cursor, "c6");
  assert.equal(r.pages, 1);
});

test("курсор меняется снова — остановка с failure cursor", async () => {
  const state = { cursor: "x1" as string | null, reads: 0 };
  const db: BotSyncDb = {
    async apply() {
      throw new Error("Курсор бота изменился — порция пропущена");
    },
    async readCursor() {
      state.reads++;
      state.cursor = `x${state.reads + 1}`;
      return state.cursor;
    },
  };
  const r = await syncBotConnection(conn("x0"), {
    fetch: botFetch([page("a", true), page("b", true), page("c", true)], []),
    db,
    lookup: publicLookup, deadline: far(),
  });
  assert.equal(r.failure, "cursor");
  assert.equal(r.pages, 0);
});

test("курсор в базе тот же, а порция отвергнута — cursor, без бесконечного цикла", async () => {
  const db: BotSyncDb = {
    async apply() {
      throw new Error("Курсор бота изменился — порция пропущена");
    },
    async readCursor() {
      return "same";
    },
  };
  const calls: Call[] = [];
  const r = await syncBotConnection(conn("same"), { fetch: botFetch([page("a", true)], calls), db, lookup: publicLookup, deadline: far() });
  assert.equal(r.failure, "cursor");
  assert.equal(calls.length, 1);
});

test("прочая ошибка базы → db, дальше не идём", async () => {
  const db: BotSyncDb = {
    async apply() {
      throw new Error("Заведение подключения к боту недоступно");
    },
    async readCursor() {
      return null;
    },
  };
  const calls: Call[] = [];
  const r = await syncBotConnection(conn(null), { fetch: botFetch([page("a", true)], calls), db, lookup: publicLookup, deadline: far() });
  assert.equal(r.failure, "db");
  assert.equal(calls.length, 1);
});

test("ключ не расшифровывается → key, запроса нет", async () => {
  const calls: Call[] = [];
  const c = { ...conn(null), key_tag: Buffer.alloc(16).toString("base64") };
  const r = await syncBotConnection(c, { fetch: botFetch([page("a", false)], calls), db: fakeDb(null).db, lookup: publicLookup, deadline: far() });
  assert.equal(r.failure, "key");
  assert.equal(calls.length, 0);
});

test("hasMore без движения курсора — проход останавливается", async () => {
  const calls: Call[] = [];
  const { db } = fakeDb("k");
  const r = await syncBotConnection(conn("k"), {
    fetch: botFetch([page("k", true), page("k", true)], calls),
    db,
    lookup: publicLookup, deadline: far(),
  });
  assert.equal(r.failure, null);
  assert.equal(calls.length, 1);
});

/** Перехват console.error на время fn. */
async function captureLogs(fn: () => Promise<void>): Promise<string[]> {
  const logs: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  try {
    await fn();
  } finally {
    console.error = orig;
  }
  return logs;
}

test("отказ базы: в лог — только вид сбоя; русский текст базы — в dbError, технический — общий", async () => {
  const cases: [string, string][] = [
    ["Заведение подключения к боту недоступно", "Заведение подключения к боту недоступно"],
    ['permission denied for table crm_guests secret-detail', BOT_DB_FALLBACK],
  ];
  for (const [message, expected] of cases) {
    const db: BotSyncDb = {
      async apply() {
        throw new Error(message);
      },
      async readCursor() {
        return null;
      },
    };
    let r: BotSyncResult | undefined;
    const logs = await captureLogs(async () => {
      r = await syncBotConnection(conn(null), { fetch: botFetch([page("a", false)], []), db, lookup: publicLookup, deadline: far() });
    });
    assert.equal(r!.failure, "db");
    assert.equal(r!.dbError, expected);
    for (const l of logs) assert.ok(!l.includes(message), l);
  }
});

test("finishPatch: удача — через 5 минут; more — сразу; сбой db — русский текст в last_error", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const base: BotSyncResult = { pages: 1, created: 0, linked: 0, updated: 0, removed: 0, skipped: 0, failure: null, more: false, dbError: null };
  const ok = finishPatch(base, now);
  assert.equal(ok.next_sync_at, "2026-12-10T12:05:00.000Z");
  assert.equal(ok.last_ok_at, now.toISOString());
  assert.equal(ok.last_error, null);
  assert.equal(ok.sync_started_at, null);
  assert.equal("last_error_at" in ok, false);
  assert.equal(finishPatch({ ...base, more: true }, now).next_sync_at, now.toISOString());
  const http = finishPatch({ ...base, failure: "http-401" }, now);
  assert.equal(http.last_error, "http-401");
  assert.equal(http.last_error_at, now.toISOString());
  assert.equal("last_ok_at" in http, false);
  assert.equal(finishPatch({ ...base, failure: "db", dbError: "Текст базы" }, now).last_error, "Текст базы");
  assert.equal(finishPatch({ ...base, failure: "db" }, now).last_error, BOT_DB_FALLBACK);
});

/** Заглушка цепочки PostgREST для update(...).eq/is(...).select(...). */
function fakeUpdateDb(rows: unknown[]) {
  const calls: unknown[][] = [];
  const q: Record<string, unknown> = {};
  for (const m of ["update", "eq", "is", "select"]) {
    q[m] = (...a: unknown[]) => {
      calls.push([m, ...a]);
      return q;
    };
  }
  q.then = (res: (v: unknown) => unknown) => res({ data: rows, error: null });
  return { calls, db: { from: () => q } as never };
}

test("finishBotConnection: только свой захват, перехваченный — строка в логе", async () => {
  const c = conn(null);
  const res: BotSyncResult = { pages: 0, created: 0, linked: 0, updated: 0, removed: 0, skipped: 0, failure: null, more: false, dbError: null };
  const mine = fakeUpdateDb([{ account_id: c.account_id }]);
  const logsOk = await captureLogs(() => finishBotConnection(c, res, mine.db));
  assert.deepEqual(logsOk, []);
  assert.ok(mine.calls.some((x) => x[0] === "eq" && x[1] === "sync_started_at" && x[2] === c.sync_started_at));
  assert.ok(mine.calls.some((x) => x[0] === "select" && x[1] === "account_id"));
  const lost = fakeUpdateDb([]);
  const logs = await captureLogs(() => finishBotConnection(c, res, lost.db));
  assert.deepEqual(logs, ["[guest-bot] итог не записан: опрос перехвачен"]);
});

test("ответ больше 8 МБ — parse, ничего не записано (и по content-length, и без него)", async () => {
  const big = new Uint8Array(BOT_MAX_BODY_BYTES + 1).fill(32);
  const streamed = () =>
    new Response(
      new ReadableStream({
        start(ctl) {
          const step = 1024 * 1024;
          for (let i = 0; i < big.length; i += step) ctl.enqueue(big.subarray(i, i + step));
          ctl.close();
        },
      }),
      { status: 200 },
    );
  const declared = () =>
    new Response("{}", { status: 200, headers: { "content-length": String(BOT_MAX_BODY_BYTES + 1) } });
  for (const resp of [streamed, declared]) {
    const { state, db } = fakeDb("c");
    const r = await syncBotConnection(conn("c"), { fetch: botFetch([resp], []), db, lookup: publicLookup, deadline: far() });
    assert.equal(r.failure, "parse");
    assert.equal(state.applied.length, 0);
    assert.equal(state.cursor, "c");
  }
});

test("процесс останавливается — новой порции нет, не сбой, more: следующий процесс продолжит", async () => {
  const calls: Call[] = [];
  const { state, db } = fakeDb("c");
  let stop = false;
  const fetch = botFetch(
    [
      () => {
        stop = true; // SIGTERM пришёл, пока шла первая порция
        return page("c1", true)();
      },
      page("c2", false),
    ],
    calls,
  );
  const r = await syncBotConnection(conn("c"), { fetch, db, lookup: publicLookup, deadline: far(), stopping: () => stop });
  assert.equal(calls.length, 1);
  assert.equal(r.pages, 1);
  assert.equal(r.failure, null);
  assert.equal(r.more, true);
  assert.equal(state.cursor, "c1");

  const none: Call[] = [];
  const r2 = await syncBotConnection(conn("c1"), {
    fetch: botFetch([page("c2", false)], none),
    db,
    lookup: publicLookup, deadline: far(),
    stopping: () => true,
  });
  assert.equal(none.length, 0);
  assert.equal(r2.failure, null);
  assert.equal(r2.more, true);
});

test("адрес бота: внутренняя сеть закрыта, локальный бот — только вне рабочей сборки", async () => {
  const to = (address: string): BotLookup => async () => [{ address, family: address.includes(":") ? 6 : 4 }];
  const prod = { allowLocal: false };
  assert.equal(await botHostAllowed("https://bot.example.test", { ...prod, lookup: publicLookup }), true);
  assert.equal(await botHostAllowed("https://bot.example.test", { ...prod, lookup: to("10.0.0.5") }), false);
  assert.equal(await botHostAllowed("https://bot.example.test", { ...prod, lookup: to("169.254.169.254") }), false);
  assert.equal(await botHostAllowed("https://bot.example.test", { ...prod, lookup: to("::ffff:127.0.0.1") }), false);
  // Хоть один внутренний адрес среди нескольких — отказ.
  const mixed: BotLookup = async () => [{ address: "93.184.216.34", family: 4 }, { address: "fd00::1", family: 6 }];
  assert.equal(await botHostAllowed("https://bot.example.test", { ...prod, lookup: mixed }), false);
  // Имя не разрешилось или пусто — отказ.
  assert.equal(await botHostAllowed("https://bot.example.test", { ...prod, lookup: async () => { throw new Error("ENOTFOUND"); } }), false);
  assert.equal(await botHostAllowed("https://bot.example.test", { ...prod, lookup: async () => [] }), false);
  // Литералы IP — без DNS.
  const noDns: BotLookup = async () => { throw new Error("DNS не нужен"); };
  assert.equal(await botHostAllowed("https://127.0.0.1", { ...prod, lookup: noDns }), false);
  assert.equal(await botHostAllowed("https://[::1]:8443", { ...prod, lookup: noDns }), false);
  assert.equal(await botHostAllowed("https://2130706433", { ...prod, lookup: noDns }), false);
  assert.equal(await botHostAllowed("https://8.8.8.8", { ...prod, lookup: noDns }), true);
  // В рабочей сборке http://127.0.0.1 и localhost закрыты, https://localhost ведёт на loopback.
  assert.equal(await botHostAllowed("http://127.0.0.1:8787", { ...prod, lookup: noDns }), false);
  assert.equal(await botHostAllowed("https://localhost", { ...prod, lookup: to("127.0.0.1") }), false);
  // Вне рабочей сборки — локальный бот.
  assert.equal(await botHostAllowed("http://127.0.0.1:8787", { allowLocal: true, lookup: noDns }), true);
  assert.equal(await botHostAllowed("http://localhost:8787", { allowLocal: true, lookup: noDns }), true);
  assert.equal(await botHostAllowed("https://10.0.0.1", { allowLocal: true, lookup: noDns }), false);
  // Причина отказа: внутренняя сеть — blocked, имя не разрешилось — unresolved.
  assert.equal(await botHostCheck("https://bot.example.test", { ...prod, lookup: to("10.0.0.5") }), "blocked");
  assert.equal(await botHostCheck("https://10.0.0.1", { ...prod, lookup: noDns }), "blocked");
  assert.equal(await botHostCheck("https://bot.example.test", { ...prod, lookup: async () => { throw new Error("ENOTFOUND"); } }), "unresolved");
  assert.equal(await botHostCheck("https://bot.example.test", { ...prod, lookup: async () => [] }), "unresolved");
  assert.equal(await botHostCheck("https://bot.example.test", { ...prod, lookup: publicLookup }), "ok");
});

test("имя бота не разрешилось: сбой network, запроса нет", async () => {
  const calls: Call[] = [];
  const { db } = fakeDb("c");
  const r = await syncBotConnection(conn("c"), {
    fetch: botFetch([page("d", false)], calls), db, deadline: far(), allowLocal: false,
    lookup: async () => { throw new Error("ENOTFOUND"); },
  });
  assert.equal(r.failure, "network");
  assert.equal(calls.length, 0);
});

test("бот во внутренней сети: запроса нет, сбой blocked, курсор на месте", async () => {
  const calls: Call[] = [];
  const { db, state } = fakeDb("c");
  const r = await syncBotConnection(conn("c"), {
    fetch: botFetch([page("d", false)], calls), db, deadline: far(), allowLocal: false,
    lookup: async () => [{ address: "192.168.0.10", family: 4 }],
  });
  assert.equal(r.failure, "blocked");
  assert.equal(calls.length, 0);
  assert.equal(state.applied.length, 0);
  assert.equal(state.cursor, "c");
});

test("переадресация не выполняется: 3xx — сбой http-3xx", async () => {
  const calls: Call[] = [];
  let redirect: RequestRedirect | undefined;
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    redirect = init?.redirect;
    calls.push({ url: String(input), auth: null });
    return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } });
  }) as typeof globalThis.fetch;
  const r = await syncBotConnection(conn("c"), { fetch, db: fakeDb("c").db, lookup: publicLookup, deadline: far() });
  assert.equal(redirect, "manual");
  assert.equal(r.failure, "http-302");
  assert.equal(calls.length, 1);
});
