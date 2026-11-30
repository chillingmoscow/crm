import { test } from "node:test";
import assert from "node:assert/strict";
import {
  INCREMENTAL_EVERY_MS,
  PAGE,
  REREAD_EVERY_MS,
  accrualDue,
  accrualMode,
  accrualPageOutcome,
  advanceAccruals,
  decideCreatedBatch,
  parseAccrualPage,
  parseAccrualState,
  parseCustomerCreated,
  parseMissingClients,
  readCards,
  runCreatedBatch,
  type AccrualState,
  type CardRead,
} from "./qr-stats-parse.ts";

const T = Date.parse("2026-11-30T12:00:00.000Z");
// Строка ответа Quick Resto в живой форме (поля — как в ответе 30.11.2026).
const item = (over: Record<string, unknown> = {}) => ({
  type: "item",
  object: {
    id: 501,
    className: "ru.edgex.quickresto.modules.crm.customer.accumulation.AccumulationTran",
    type: "CREDIT",
    result: "APPROVED",
    regTime: T,
    amount: 75,
    totalSum: 1500.5,
    tranOwner: { id: 77, className: "x", deleted: false, title: "—" },
    orderWeb: { id: 9001, className: "x", deleted: false, title: "—" },
    children: [],
    ...over,
  },
});

test("строка накоплений: id операции, клиент, чек, время ISO, сумма чека, статус", () => {
  const page = parseAccrualPage({ ds: [item()], utilityData: {} });
  assert.deepEqual(page, {
    fetched: 1,
    dropped: 0,
    lastId: 501,
    rows: [
      {
        tranId: "501",
        qrId: 77,
        orderId: 9001,
        regTime: "2026-11-30T12:00:00.000Z",
        total: 1500.5,
        approved: true,
      },
    ],
  });
});

test("отменённая операция — approved=false, отрицательная сумма (возврат) как есть", () => {
  const [row] = parseAccrualPage({
    ds: [item({ result: "CANCELLED", totalSum: -200 })],
  }).rows;
  assert.equal(row.approved, false);
  assert.equal(row.total, -200);
  // Неизвестный статус не считается учтённым.
  assert.equal(parseAccrualPage({ ds: [item({ result: "PENDING" })] }).rows[0].approved, false);
});

test("строки без клиента, чека, id или времени пропускаются, но входят в fetched", () => {
  const page = parseAccrualPage({
    ds: [
      item({ orderWeb: undefined }),
      item({ tranOwner: null }),
      item({ id: undefined }),
      item({ id: "abc" }),
      item({ regTime: "2026-11-30" }),
      item({ totalSum: 1e13 }),
      item({ id: 502, regTime: T - 1000 }),
      // Последняя строка — ручное начисление без чека: её id всё равно последний.
      item({ id: 499, orderWeb: undefined }),
    ],
  });
  assert.equal(page.fetched, 8);
  assert.equal(page.dropped, 7);
  assert.deepEqual(page.rows.map((r) => r.tranId), ["502"]);
  assert.equal(page.lastId, 499);
});

test("сумма чека без totalSum — 0, строка без обёртки тоже читается", () => {
  const page = parseAccrualPage({ ds: [item({ totalSum: undefined }).object] });
  assert.equal(page.rows[0].total, 0);
  assert.equal(page.rows[0].tranId, "501");
});

test("время вне формата ISO не уходит в базу: дата до 1970 и после 9999 — пропуск", () => {
  const page = parseAccrualPage({
    ds: [item({ regTime: -1 }), item({ regTime: 1e16 }), item({ regTime: 0 })],
  });
  assert.equal(page.dropped, 2);
  // 1970 — в формате: базе решать (пропустит как дату вне 2000…завтра).
  assert.equal(page.rows[0].regTime, "1970-01-01T00:00:00.000Z");
});

test("сломанная страница — ошибка, пустая — конец списка", () => {
  assert.throws(() => parseAccrualPage({}), /страницу накоплений/);
  assert.throws(() => parseAccrualPage(null), /страницу накоплений/);
  assert.throws(
    () => parseAccrualPage({ ds: Array.from({ length: 5001 }, () => item()) }),
    /страницу накоплений/,
  );
  assert.deepEqual(parseAccrualPage({ ds: [] }), {
    fetched: 0,
    rows: [],
    dropped: 0,
    lastId: null,
  });
});

const state = (over: Partial<AccrualState> = {}): AccrualState => ({
  phase: "incremental",
  offset: 0,
  cursorTranId: 90000,
  lastRunAt: "2026-11-30T11:50:00.000Z",
  ...over,
});

test("состояние накоплений: проверка формы", () => {
  assert.deepEqual(
    parseAccrualState({
      phase: "backfill",
      offset: 2000,
      cursor: null,
      cursorTranId: null,
      fullReadAt: null,
      lastRunAt: null,
    }),
    { phase: "backfill", offset: 2000, cursorTranId: null, lastRunAt: null },
  );
  assert.equal(parseAccrualState({ phase: "incremental", offset: 0, cursorTranId: 123 }).cursorTranId, 123);
  assert.throws(() => parseAccrualState({ phase: "x", offset: 0 }));
  assert.throws(() => parseAccrualState({ phase: "backfill", offset: -1 }));
  assert.throws(() => parseAccrualState(null));
});

test("режим: полный проход, перечитывание раз в неделю, дочитывание", () => {
  const recent = new Date(T - 3600_000).toISOString();
  assert.equal(accrualMode(state({ phase: "backfill" }), null, T), "backfill");
  assert.equal(accrualMode(state(), recent, T), "incremental");
  assert.equal(accrualMode(state(), new Date(T - REREAD_EVERY_MS).toISOString(), T), "reread");
  assert.equal(accrualMode(state(), null, T), "reread");
  // Без курсора дочитывать не до чего — список целиком.
  assert.equal(accrualMode(state({ cursorTranId: null }), recent, T), "reread");
  // Перечитывание, начатое со сдвигом, продолжается в том же режиме.
  const old = new Date(T - REREAD_EVERY_MS - 1).toISOString();
  assert.equal(accrualMode(state({ offset: 3000 }), old, T), "reread");
  assert.equal(accrualMode(state({ offset: 3000 }), old, T + 3600_000), "reread");
});

test("пора ли читать: начатый проход — всегда, дочитывание — раз в полчаса", () => {
  assert.equal(accrualDue(state(), "incremental", T), false);
  assert.equal(
    accrualDue(state({ lastRunAt: new Date(T - INCREMENTAL_EVERY_MS).toISOString() }), "incremental", T),
    true,
  );
  assert.equal(accrualDue(state({ lastRunAt: null }), "incremental", T), true);
  assert.equal(accrualDue(state({ offset: 250 }), "incremental", T), true);
  assert.equal(accrualDue(state(), "reread", T), true);
  assert.equal(accrualDue(state({ phase: "backfill" }), "backfill", T), true);
});

test("страница 500 строк: 2 000 — 17 с при пределе запроса 20 с", () => {
  assert.equal(PAGE, 500);
});

test("полный проход и перечитывание закрываются только пустой страницей", () => {
  for (const mode of ["backfill", "reread"] as const) {
    assert.equal(accrualPageOutcome(mode, { fetched: PAGE, lastId: 1 }, PAGE, 90000), "continue");
    assert.equal(accrualPageOutcome(mode, { fetched: 10, lastId: 1 }, PAGE, 90000), "continue");
    assert.equal(accrualPageOutcome(mode, { fetched: 0, lastId: null }, PAGE, 90000), "close");
  }
});

test("дочитывание останавливается по id операции, а не по времени", () => {
  const page = (lastId: number | null, fetched = PAGE) => ({ fetched, lastId });
  // Последняя строка новее курсора — ниже ещё могут быть новые.
  assert.equal(accrualPageOutcome("incremental", page(90001), PAGE, 90000), "continue");
  // Дошли до прочитанной прошлым проходом строки — всё ниже тоже прочитано.
  assert.equal(accrualPageOutcome("incremental", page(90000), PAGE, 90000), "close");
  assert.equal(accrualPageOutcome("incremental", page(85000), PAGE, 90000), "close");
  // Неполная страница — конец списка.
  assert.equal(accrualPageOutcome("incremental", page(95000, 3), PAGE, 90000), "close");
  assert.equal(accrualPageOutcome("incremental", page(null, 0), PAGE, 90000), "close");
  // Страница без id — читать дальше.
  assert.equal(accrualPageOutcome("incremental", page(null), PAGE, 90000), "continue");
});

// Список Quick Resto в памяти: строки по убыванию id.
function list(n: number, regTime: (i: number) => number = (i) => T - i * 3600_000) {
  return Array.from({ length: n }, (_, i) =>
    item({ id: 100000 - i, regTime: regTime(i), orderWeb: { id: 500000 - i } }),
  );
}
function run(
  rows: ReturnType<typeof list>,
  st: AccrualState,
  mode: "backfill" | "incremental" | "reread",
  pagesAllowed = Infinity,
) {
  const reads: [number, number][] = [];
  const saves: { offset: number; fetched: number; rows: number; last: boolean; passRows: number | null }[] = [];
  return advanceAccruals({
    state: st,
    mode,
    readPage: async (start, count) => {
      reads.push([start, count]);
      return { ds: rows.slice(start, start + count) };
    },
    save: async (p) => {
      saves.push({ offset: p.offset, fetched: p.fetched, rows: p.rows.length, last: p.last, passRows: p.passRows });
    },
    keepGoing: (pages) => pages < pagesAllowed,
  }).then((result) => ({ result, reads, saves }));
}

test("полный проход: страницы до пустой, закрытие пустой страницей с числом строк прохода", async () => {
  const rows = list(1200);
  const { result, saves } = await run(rows, state({ phase: "backfill", cursorTranId: null }), "backfill");
  assert.deepEqual(saves, [
    { offset: 0, fetched: 500, rows: 500, last: false, passRows: null },
    { offset: 500, fetched: 500, rows: 500, last: false, passRows: null },
    // Неполная страница — ещё не конец: Quick Resto должен подтвердить его пустой.
    { offset: 1000, fetched: 200, rows: 200, last: false, passRows: null },
    { offset: 1200, fetched: 0, rows: 0, last: true, passRows: 1200 },
  ]);
  assert.deepEqual(result, { pages: 4, rows: 1200, closed: true, closedEmpty: true });
});

test("ход кончился посреди прохода — следующий продолжает с сохранённого сдвига", async () => {
  const rows = list(1200);
  const first = await run(rows, state({ phase: "backfill", cursorTranId: null }), "backfill", 2);
  assert.equal(first.result.closed, false);
  assert.deepEqual(first.reads, [[0, 500], [500, 500]]);
  const next = await run(rows, state({ phase: "backfill", cursorTranId: null, offset: 1000 }), "backfill");
  assert.deepEqual(next.reads, [[1000, 500], [1200, 500]]);
  assert.deepEqual(next.saves.at(-1), { offset: 1200, fetched: 0, rows: 0, last: true, passRows: 1200 });
});

test("перечитывание идёт до конца списка, как полный проход", async () => {
  const rows = list(700);
  const { result, saves } = await run(rows, state(), "reread");
  assert.deepEqual(saves.map((s) => [s.offset, s.fetched, s.last, s.passRows]), [
    [0, 500, false, null],
    [500, 200, false, null],
    [700, 0, true, 700],
  ]);
  assert.equal(result.closedEmpty, true);
});

test("дочитывание: до строки, прочитанной прошлым проходом, по id", async () => {
  // Новых строк 120 (id 100000…99881), дальше — прочитанные (курсор 99880).
  const rows = list(5000);
  const { saves, result } = await run(rows, state({ cursorTranId: 99880 }), "incremental");
  assert.deepEqual(saves, [{ offset: 0, fetched: 500, rows: 500, last: true, passRows: 500 }]);
  assert.equal(result.closedEmpty, false);
  // Новых строк больше страницы — дочитывание идёт дальше, до страницы с курсором.
  const many = await run(rows, state({ cursorTranId: 100000 - 1200 }), "incremental");
  assert.deepEqual(many.saves.map((s) => [s.offset, s.fetched, s.last, s.passRows]), [
    [0, 500, false, null],
    [500, 500, false, null],
    [1000, 500, true, 1500],
  ]);
  // Строки с офлайн-касс со старым regTime сверху не останавливают проход раньше времени,
  // а касса со спешащими часами — не продлевает его.
  const skewed = list(5000, (i) => (i < 600 ? T - 10 * 24 * 3600_000 : T + 24 * 3600_000));
  const s2 = await run(skewed, state({ cursorTranId: 100000 - 700 }), "incremental");
  assert.deepEqual(s2.saves.map((s) => [s.offset, s.last, s.passRows]), [
    [0, false, null],
    [500, true, 1000],
  ]);
  // Конец списка раньше курсора — неполная страница закрывает проход.
  const short = await run(list(30), state({ cursorTranId: 1 }), "incremental");
  assert.deepEqual(short.saves, [{ offset: 0, fetched: 30, rows: 30, last: true, passRows: 30 }]);
});

test("дата регистрации из карточки клиента", () => {
  assert.equal(
    parseCustomerCreated({ id: 77, createTime: "2024-05-01T10:00:00.123Z" }, 77),
    "2024-05-01T10:00:00.123Z",
  );
  // Бэк-офис отдаёт мс; строка с поясом приводится к UTC.
  assert.equal(parseCustomerCreated({ id: 77, createTime: Date.parse("2024-05-01T10:00:00Z") }, 77), "2024-05-01T10:00:00.000Z");
  assert.equal(parseCustomerCreated({ id: "77", createTime: "2024-05-01T13:00:00+03:00" }, 77), "2024-05-01T10:00:00.000Z");
  // Нет даты — null (клиент прочитан, дата неизвестна).
  assert.equal(parseCustomerCreated({ id: 77 }, 77), null);
  assert.equal(parseCustomerCreated({ id: 77, createTime: "вчера" }, 77), null);
  // Чужая карточка или не карточка — undefined.
  assert.equal(parseCustomerCreated({ id: 78, createTime: "2024-05-01T10:00:00Z" }, 77), undefined);
  assert.equal(parseCustomerCreated(null, 77), undefined);
  assert.equal(parseCustomerCreated([], 77), undefined);
});

test("клиенты без даты регистрации", () => {
  assert.deepEqual(parseMissingClients({ ids: [3, 2, 1], remaining: 10 }), [3, 2, 1]);
  assert.deepEqual(parseMissingClients({ ids: [], remaining: 0 }), []);
  assert.throws(() => parseMissingClients({ ids: [0], remaining: 1 }));
  assert.throws(() => parseMissingClients({ ids: [1] }));
  assert.throws(() => parseMissingClients(null));
});

// Карточки по id: число — дата (мс), "500" — Quick Resto отвечает 500 (null),
// "500once" — 500 только в первый раз, "other" — чужая карточка, "throw" — сбой чтения.
function cards(map: Record<number, number | "500" | "500once" | "other" | "throw">) {
  const calls: number[] = [];
  const sleeps: number[] = [];
  const seen = new Set<number>();
  return {
    calls,
    sleeps,
    readCard: async (id: number) => {
      calls.push(id);
      const v = map[id];
      if (v === "throw") throw Error("Quick Resto временно ограничил частоту запросов");
      if (v === "500") return null;
      if (v === "500once") {
        if (!seen.has(id)) {
          seen.add(id);
          return null;
        }
        return { id, createTime: "2023-01-01T00:00:00.000Z" };
      }
      if (v === "other") return { id: id + 1, createTime: "2023-01-01T00:00:00.000Z" };
      return { id, createTime: new Date(v).toISOString() };
    },
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
  };
}

test("карточки: 500 повторяется один раз, разовый сбой даёт дату", async () => {
  const c = cards({ 1: T, 2: "500once", 3: "500", 4: "other" });
  const { reads, error } = await readCards({ ids: [1, 2, 3, 4], readCard: c.readCard, sleep: c.sleep, keepGoing: () => true });
  assert.equal(error, undefined);
  assert.deepEqual(c.calls, [1, 2, 2, 3, 3, 4]);
  assert.deepEqual(c.sleeps, [1500, 1500]);
  assert.deepEqual(reads, [
    { id: 1, kind: "card", createdAt: new Date(T).toISOString() },
    { id: 2, kind: "card", createdAt: "2023-01-01T00:00:00.000Z" },
    { id: 3, kind: "missing" },
    { id: 4, kind: "unparseable" },
  ]);
});

test("карточки: сбой чтения прерывает пачку, прочитанное возвращается", async () => {
  const c = cards({ 1: T, 2: "throw", 3: T });
  const { reads, error } = await readCards({ ids: [1, 2, 3], readCard: c.readCard, sleep: c.sleep, keepGoing: () => true });
  assert.ok(error instanceof Error);
  assert.deepEqual(reads.map((r) => r.id), [1]);
  // Время кончилось — дальше не читаем.
  let n = 0;
  const timed = await readCards({ ids: [1, 3], readCard: c.readCard, sleep: c.sleep, keepGoing: () => n++ < 1 });
  assert.deepEqual(timed.reads.map((r) => r.id), [1]);
});

test("пачка: 500 при живом Quick Resto — без даты, при неживом — не пишутся", () => {
  const reads: CardRead[] = [
    { id: 1, kind: "card", createdAt: "2023-01-01T00:00:00.000Z" },
    { id: 2, kind: "card", createdAt: null },
    { id: 3, kind: "unparseable" },
    { id: 4, kind: "missing" },
  ];
  const alive = decideCreatedBatch(reads, { alive: true });
  assert.equal(alive.fail, null);
  assert.deepEqual(alive.rows, [
    { qrId: 1, createdAt: "2023-01-01T00:00:00.000Z" },
    { qrId: 2, createdAt: null },
    { qrId: 3, createdAt: null },
    { qrId: 4, createdAt: null },
  ]);
  assert.deepEqual([alive.dated, alive.unparseable, alive.missing], [1, 1, 1]);
  const down = decideCreatedBatch(reads, { alive: false });
  assert.deepEqual(down.rows.map((r) => r.qrId), [1, 2, 3]);
  assert.match(down.fail ?? "", /1 клиентов не записаны/);
  // Без 500 проверка не нужна.
  assert.equal(decideCreatedBatch(reads.slice(0, 3), { alive: false }).fail, null);
});

// Очередь дат регистрации в памяти: голова — первые 20 id без записи.
function queue(ids: number[]) {
  const pending = new Set(ids);
  return {
    head: () => [...pending].slice(0, 20),
    save: (rows: { qrId: number }[]) => rows.forEach((r) => pending.delete(r.qrId)),
    pending,
  };
}

test("500 в голове очереди при живом Quick Resto пишутся без даты — очередь идёт дальше", async () => {
  for (const k of [3, 20]) {
    const ids = Array.from({ length: 30 }, (_, i) => 1000 + i);
    const map: Record<number, number | "500"> = {};
    ids.forEach((id, i) => (map[id] = i < k ? "500" : T));
    const c = cards(map);
    const q = queue(ids);
    let checks = 0;
    for (let batch = 0; batch < 2; batch++) {
      const { decision, error, truncated } = await runCreatedBatch({
        ids: q.head(),
        readCard: c.readCard,
        sleep: c.sleep,
        keepGoing: () => true,
        canCheck: () => true,
        checkAlive: async () => {
          checks++;
        },
      });
      assert.equal(error, undefined);
      assert.equal(decision.fail, null);
      assert.equal(truncated, false);
      q.save(decision.rows);
    }
    assert.equal(q.pending.size, 0, `k=${k}: очередь не продвинулась`);
    assert.ok(checks >= 1);
  }
});

test("Quick Resto не отвечает: 500 не пишутся, ответившие — да, ход с ошибкой", async () => {
  const ids = Array.from({ length: 20 }, (_, i) => 1000 + i);
  const map: Record<number, number | "500"> = {};
  ids.forEach((id, i) => (map[id] = i < 5 ? "500" : T));
  const c = cards(map);
  const outage = Error("Quick Resto: ошибка чтения (502)");
  const r = await runCreatedBatch({
    ids,
    readCard: c.readCard,
    sleep: c.sleep,
    keepGoing: () => true,
    canCheck: () => true,
    checkAlive: async () => {
      throw outage;
    },
  });
  assert.equal(r.error, outage);
  assert.deepEqual(r.decision.rows.map((x) => x.qrId), ids.slice(5));
  assert.equal(r.decision.missing, 5);
});

test("пачка, не дочитанная по времени, — не сбой: пишется прочитанное, 500 — без даты после проверки", async () => {
  const c = cards({ 1: T, 2: "500", 3: T });
  let n = 0;
  let checked = false;
  const r = await runCreatedBatch({
    ids: [1, 2, 3],
    readCard: c.readCard,
    sleep: c.sleep,
    keepGoing: () => n++ < 2,
    canCheck: () => true,
    checkAlive: async () => {
      checked = true;
    },
  });
  assert.equal(r.error, undefined);
  assert.equal(r.truncated, true);
  assert.equal(r.decision.fail, null);
  assert.equal(checked, true);
  assert.deepEqual(r.decision.rows, [
    { qrId: 1, createdAt: new Date(T).toISOString() },
    { qrId: 2, createdAt: null },
  ]);
});

test("пачка из одних 500, обрезанная по времени, при живом Quick Resto записывается — очередь не стоит", async () => {
  const ids = Array.from({ length: 20 }, (_, i) => 2000 + i);
  const c = cards(Object.fromEntries(ids.map((id) => [id, "500" as const])));
  const q = queue(ids);
  let reads = 0;
  let checks = 0;
  const r = await runCreatedBatch({
    ids: q.head(),
    readCard: async (id) => {
      reads++;
      return c.readCard(id);
    },
    sleep: c.sleep,
    // Время на карточки кончилось после пяти клиентов (по два запроса на 500).
    keepGoing: () => reads < 10,
    canCheck: () => true,
    checkAlive: async () => {
      checks++;
    },
  });
  assert.equal(checks, 1);
  assert.equal(r.error, undefined);
  assert.equal(r.truncated, true);
  assert.equal(r.decision.fail, null);
  assert.deepEqual(r.decision.rows, ids.slice(0, 5).map((qrId) => ({ qrId, createdAt: null })));
  q.save(r.decision.rows);
  assert.deepEqual(q.head().slice(0, 1), [2005]);
});

test("не осталось времени и на проверку — Quick Resto не проверяется, 500 не пишутся, не сбой", async () => {
  const c = cards({ 1: T, 2: "500" });
  let late = false;
  let checked = false;
  const r = await runCreatedBatch({
    ids: [1, 2],
    readCard: async (id) => {
      const card = await c.readCard(id);
      if (id === 2) late = true;
      return card;
    },
    sleep: c.sleep,
    keepGoing: () => !late,
    canCheck: () => !late,
    checkAlive: async () => {
      checked = true;
    },
  });
  assert.equal(checked, false);
  assert.equal(r.error, undefined);
  assert.equal(r.truncated, true);
  assert.equal(r.decision.fail, null);
  assert.deepEqual(r.decision.rows, [{ qrId: 1, createdAt: new Date(T).toISOString() }]);
});

test("чтение прервано сбоем — проверка не нужна, 500 не пишутся", async () => {
  const c = cards({ 1: "500", 2: T, 3: "throw" });
  let checked = false;
  const r = await runCreatedBatch({
    ids: [1, 2, 3],
    readCard: c.readCard,
    sleep: c.sleep,
    keepGoing: () => true,
    canCheck: () => true,
    checkAlive: async () => {
      checked = true;
    },
  });
  assert.ok(r.error instanceof Error);
  assert.equal(checked, false);
  assert.deepEqual(r.decision.rows.map((x) => x.qrId), [2]);
});
