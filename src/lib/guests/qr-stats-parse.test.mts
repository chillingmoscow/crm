import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FULL_PAGE,
  INCREMENTAL_EVERY_MS,
  INCREMENTAL_PAGE,
  OVERLAP_MS,
  REREAD_EVERY_MS,
  accrualDue,
  accrualMode,
  accrualPageOutcome,
  accrualPageSize,
  advanceAccruals,
  parseAccrualPage,
  parseAccrualState,
  parseCustomerCreated,
  parseMissingClients,
  type AccrualState,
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
    lastRegTimeMs: T,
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
    ],
  });
  assert.equal(page.fetched, 7);
  assert.equal(page.dropped, 6);
  assert.deepEqual(page.rows.map((r) => r.tranId), ["502"]);
  assert.equal(page.lastRegTimeMs, T - 1000);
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
    lastRegTimeMs: null,
  });
});

const state = (over: Partial<AccrualState> = {}): AccrualState => ({
  phase: "incremental",
  offset: 0,
  cursor: "2026-11-30T10:00:00.000Z",
  lastRunAt: "2026-11-30T11:50:00.000Z",
  ...over,
});

test("состояние накоплений: проверка формы", () => {
  assert.deepEqual(
    parseAccrualState({
      phase: "backfill",
      offset: 2000,
      cursor: null,
      fullReadAt: null,
      lastRunAt: null,
    }),
    { phase: "backfill", offset: 2000, cursor: null, lastRunAt: null },
  );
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
  assert.equal(accrualMode(state({ cursor: null }), recent, T), "reread");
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

test("размер страницы", () => {
  assert.equal(accrualPageSize("backfill"), FULL_PAGE);
  assert.equal(accrualPageSize("reread"), FULL_PAGE);
  assert.equal(accrualPageSize("incremental"), INCREMENTAL_PAGE);
  assert.ok(FULL_PAGE <= 1000, "2 000 строк — 17 с при пределе запроса 20 с");
});

test("полный проход и перечитывание закрываются только пустой страницей", () => {
  for (const mode of ["backfill", "reread"] as const) {
    assert.equal(accrualPageOutcome(mode, { fetched: 1000, lastRegTimeMs: 0 }, 1000, null), "continue");
    assert.equal(accrualPageOutcome(mode, { fetched: 10, lastRegTimeMs: 0 }, 1000, null), "continue");
    assert.equal(accrualPageOutcome(mode, { fetched: 0, lastRegTimeMs: null }, 1000, null), "close");
  }
});

test("дочитывание: до курсора с запасом двое суток или до конца списка", () => {
  const cursor = new Date(T).toISOString();
  const page = (lastRegTimeMs: number | null, fetched = INCREMENTAL_PAGE) => ({ fetched, lastRegTimeMs });
  // Последняя строка новее курсора минус запас — ниже ещё могут быть новые.
  assert.equal(accrualPageOutcome("incremental", page(T - OVERLAP_MS + 1), INCREMENTAL_PAGE, cursor), "continue");
  assert.equal(accrualPageOutcome("incremental", page(T - OVERLAP_MS), INCREMENTAL_PAGE, cursor), "continue");
  assert.equal(accrualPageOutcome("incremental", page(T - OVERLAP_MS - 1), INCREMENTAL_PAGE, cursor), "close");
  // Неполная страница — конец списка.
  assert.equal(accrualPageOutcome("incremental", page(T + 1000, 3), INCREMENTAL_PAGE, cursor), "close");
  assert.equal(accrualPageOutcome("incremental", page(null, 0), INCREMENTAL_PAGE, cursor), "close");
  // Страница без времени — читать дальше.
  assert.equal(accrualPageOutcome("incremental", page(null), INCREMENTAL_PAGE, cursor), "continue");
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
  // Чужая карточка или не карточка — undefined (перечитать позже).
  assert.equal(parseCustomerCreated({ id: 78, createTime: "2024-05-01T10:00:00Z" }, 77), undefined);
  assert.equal(parseCustomerCreated(null, 77), undefined);
  assert.equal(parseCustomerCreated([], 77), undefined);
});

test("клиенты без даты регистрации", () => {
  assert.deepEqual(parseMissingClients({ ids: [3, 2, 1], remaining: 10 }), [3, 2, 1]);
  assert.deepEqual(parseMissingClients({ ids: [], remaining: 0 }), []);
  assert.throws(() => parseMissingClients({ ids: [0] }));
  assert.throws(() => parseMissingClients(null));
});

// Список Quick Resto в памяти: строки по убыванию id, regTime через час вниз от T.
function list(n: number, step = 3600_000) {
  return Array.from({ length: n }, (_, i) =>
    item({ id: 100000 - i, regTime: T - i * step, orderWeb: { id: 500000 - i } }),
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
  let left = pagesAllowed;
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
    keepGoing: () => left-- > 0,
  }).then((result) => ({ result, reads, saves }));
}

test("полный проход: страницы до пустой, закрытие пустой страницей с числом строк прохода", async () => {
  const rows = list(2500);
  const { result, saves } = await run(rows, state({ phase: "backfill", cursor: null }), "backfill");
  assert.deepEqual(saves, [
    { offset: 0, fetched: 1000, rows: 1000, last: false, passRows: null },
    { offset: 1000, fetched: 1000, rows: 1000, last: false, passRows: null },
    // Неполная страница — ещё не конец: Quick Resto должен подтвердить его пустой.
    { offset: 2000, fetched: 500, rows: 500, last: false, passRows: null },
    { offset: 2500, fetched: 0, rows: 0, last: true, passRows: 2500 },
  ]);
  assert.deepEqual(result, { pages: 4, rows: 2500, closed: true, closedEmpty: true });
});

test("ход кончился посреди прохода — следующий продолжает с сохранённого сдвига", async () => {
  const rows = list(2500);
  const first = await run(rows, state({ phase: "backfill", cursor: null }), "backfill", 2);
  assert.equal(first.result.closed, false);
  assert.deepEqual(first.reads, [[0, 1000], [1000, 1000]]);
  const next = await run(rows, state({ phase: "backfill", cursor: null, offset: 2000 }), "backfill");
  assert.deepEqual(next.reads, [[2000, 1000], [2500, 1000]]);
  assert.deepEqual(next.saves.at(-1), { offset: 2500, fetched: 0, rows: 0, last: true, passRows: 2500 });
});

test("перечитывание идёт до конца списка, как полный проход", async () => {
  const rows = list(1200);
  const { result, saves } = await run(rows, state(), "reread");
  assert.deepEqual(saves.map((s) => [s.offset, s.fetched, s.last, s.passRows]), [
    [0, 1000, false, null],
    [1000, 200, false, null],
    [1200, 0, true, 1200],
  ]);
  assert.equal(result.closedEmpty, true);
});

test("дочитывание: страница до курсора с запасом закрывает проход", async () => {
  // Строки через час: курсор — 10 часов назад, запас — 48 часов: старше курсора на
  // 48 часов строка №59; страница 250 строк закрывает проход сразу.
  const rows = list(5000);
  const cursor = new Date(T - 10 * 3600_000).toISOString();
  const { saves, result } = await run(rows, state({ cursor }), "incremental");
  assert.deepEqual(saves, [{ offset: 0, fetched: 250, rows: 250, last: true, passRows: 250 }]);
  assert.equal(result.closedEmpty, false);
  // Новых строк больше страницы — дочитывание идёт дальше.
  const busy = list(5000, 60_000);
  const many = await run(busy, state({ cursor }), "incremental");
  assert.deepEqual(many.saves.map((s) => [s.offset, s.fetched, s.last, s.passRows]), [
    [0, 250, false, null],
    [250, 250, false, null],
    [500, 250, false, null],
    [750, 250, false, null],
    [1000, 250, false, null],
    [1250, 250, false, null],
    [1500, 250, false, null],
    [1750, 250, false, null],
    [2000, 250, false, null],
    [2250, 250, false, null],
    [2500, 250, false, null],
    [2750, 250, false, null],
    [3000, 250, false, null],
    [3250, 250, true, 3500],
  ]);
  // Конец списка раньше курсора — неполная страница закрывает проход.
  const short = await run(list(30), state({ cursor }), "incremental");
  assert.deepEqual(short.saves, [{ offset: 0, fetched: 30, rows: 30, last: true, passRows: 30 }]);
});
