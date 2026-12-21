import { test } from "node:test";
import assert from "node:assert/strict";
import { sendStockAct } from "./send.ts";
import { postStockAct, unpostStockAct, employeeShortName } from "./post.ts";
import { SCOPE, fakeCommands, fakePort, fakeStore, line, makeAct, makeCookingAct, portFor, settleCancelling } from "./fakes.mts";

const NOW = Date.UTC(2026, 11, 19, 20, 0, 30);

/** Отправленный акт, готовый к проведению. */
async function sentAct(actOver = {}, portOpts = {}, employees = new Map()) {
  const store = fakeStore(makeAct(actOver), employees);
  const port = fakePort(portOpts);
  const kind = store.act.kind;
  const followed = [];
  const refreshed = [];
  const commands = fakeCommands(store);
  const deps = {
    db: store,
    portFor: portFor(port, kind),
    commands,
    now: () => NOW,
    scope: SCOPE,
    sleep: async () => {},
    followUp: {
      async afterPosted(info) {
        followed.push(info);
        return null;
      },
      async refreshJournal(scope) {
        refreshed.push(scope);
      },
    },
  };
  const sent = await sendStockAct(deps, store.act.id);
  assert.equal(sent.status, "pending");
  return { store, port, commands, deps, followed, refreshed };
}

test("Quick Resto не провёл акт (processed:false после process) — ok:false, акт остаётся в проведении", async () => {
  const { store, port, commands, deps, followed } = await sentAct({}, { processNoop: true });
  const r = await postStockAct(deps, store.act.id, store.act.revision);
  assert.equal(r.ok, false);
  assert.match(r.error, /не провёл/);
  assert.equal(store.act.status, "posting");
  assert.equal(store.act.lastError, r.error);
  assert.equal(store.act.docs[0].processed, false);
  assert.ok(!commands.calls.includes("markPosted"));
  assert.equal(followed.length, 0);
  assert.ok(port.calls.includes("process:11069"));
});

test("«Один сотрудник» со связкой Quick Resto — корреспондент меняется до проведения", async () => {
  const employees = new Map([["emp-1", { quickrestoId: 45, name: "Sheerly Bot" }]]);
  const { store, port, deps, followed } = await sentAct(
    { payerPool: "personal", payerKey: "emp-1" },
    {},
    employees,
  );
  const r = await postStockAct(deps, store.act.id, store.act.revision);
  assert.deepEqual(r, { ok: true, shortages: [], notice: null });
  const customer = port.calls.findIndex((c) => c.startsWith("customer:11069:45"));
  const processed = port.calls.indexOf("process:11069");
  assert.ok(customer >= 0, "updateCustomer вызван");
  assert.ok(customer < processed, "updateCustomer до process");
  assert.ok(port.calls.includes("customer:11069:45:Bot S."));
  assert.equal(store.act.status, "posted");
  assert.equal(followed.length, 1);
  assert.deepEqual(followed[0].qrExternalIds, [11069]);
  assert.equal(followed[0].payerPool, "personal");
});

test("«Один сотрудник» без связки Quick Resto — без смены корреспондента, проведение идёт", async () => {
  const employees = new Map([["emp-1", { quickrestoId: null, name: "Иван Петров" }]]);
  const { store, port, deps } = await sentAct({ payerPool: "personal", payerKey: "emp-1" }, {}, employees);
  const r = await postStockAct(deps, store.act.id, store.act.revision);
  assert.equal(r.ok, true);
  assert.ok(!port.calls.some((c) => c.startsWith("customer:")));
  assert.ok(port.calls.includes("process:11069"));
  assert.equal(store.act.status, "posted");
});

test("недостаток остатка — в shortages «было → станет», проведение не блокируется", async () => {
  const { store, deps } = await sentAct(
    { lines: [line({ id: "l1", product: 2798, quantity: 0.5, name: "Табак Darkside" }), line({ id: "l2", product: 2799, quantity: 1 })] },
    { stock: { 2798: 0.2, 2799: 5 } },
  );
  const r = await postStockAct(deps, store.act.id, store.act.revision);
  assert.equal(r.ok, true);
  assert.deepEqual(r.shortages, [{ name: "Табак Darkside", before: 0.2, after: -0.3 }]);
  assert.equal(store.act.status, "posted");
});

test("нехватка по блюду — у продукта из техкарты, а не у самого блюда", async () => {
  const syrup = { cardProduct: { id: 1231, title: "Сироп", className: "x.SingleProduct", measureUnit: { name: "л" } }, cardProductQty: 0.01, storeProductVersion: { pack: 1 } };
  const post = async (method, storeQuantity) => {
    const { store, port, deps } = await sentAct(
      { lines: [line({ id: "l1", product: 1110, quantity: 2, name: "Сироп / Сахар", kind: "dish" })] },
      { stock: { 1110: 0 }, products: { 1110: { routeWithdrawType: method } }, routeCards: { 1110: [{ ...syrup, storeQuantity }] } },
    );
    const r = await postStockAct(deps, store.act.id, store.act.revision);
    return { r, port };
  };
  assert.deepEqual((await post("FIRST_ONESELF_THEN_BYROUTING", 0.5)).r.shortages, []);
  assert.deepEqual((await post("BYROUTING", 0.005)).r.shortages, [{ name: "Сироп", unitName: "л", before: 0.005, after: -0.015 }]);
  assert.deepEqual((await post("BYONESELF", 0.5)).r.shortages, [{ name: "Сироп / Сахар", before: 0, after: -2 }]);
  // Метод не прочитался — о нехватке молчим, проведение идёт.
  const unknown = await post(undefined, 0.5);
  assert.deepEqual(unknown.r, { ok: true, shortages: [], notice: null });
  assert.ok(unknown.port.calls.includes("process:11069"));
});

test("частичный сбой: проведённый документ помечен, повтор продолжает с непроведённого", async () => {
  const { store, port, deps } = await sentAct(
    {
      lines: [
        line({ id: "l1", product: 2798, quantity: 0.5, reason: 7 }),
        line({ id: "l2", product: 2799, quantity: 1, reason: 8 }),
      ],
    },
    { failProcess: new Set([11070]) },
  );
  const first = await postStockAct(deps, store.act.id, store.act.revision);
  assert.equal(first.ok, false);
  assert.equal(store.act.status, "posting");
  const byExt = new Map(store.act.docs.map((d) => [d.qrExternalId, d]));
  assert.equal(byExt.get(11069).processed, true);
  assert.equal(byExt.get(11070).processed, false);

  port.opts.failProcess = new Set();
  const retry = await postStockAct(deps, store.act.id, store.act.revision);
  assert.equal(retry.ok, true);
  assert.equal(port.calls.filter((c) => c === "process:11069").length, 1, "проведённый повторно не проводится");
  assert.equal(port.calls.filter((c) => c === "process:11070").length, 2);
  assert.equal(store.act.status, "posted");
});

test("неотправленная правка — проведение отказывает до Quick Resto", async () => {
  const { store, port, deps } = await sentAct();
  store.act.revision = 2; // правка ещё не синхронизирована
  const before = port.calls.length;
  const r = await postStockAct(deps, store.act.id, 2);
  assert.equal(r.ok, false);
  assert.match(r.error, /Правка ещё не дошла/);
  assert.equal(port.calls.length, before);
});

test("отмена проведения ждёт UNPROCESSED и возвращает акт в «Ждёт проведения»", async () => {
  const { store, port, commands, deps } = await sentAct();
  await postStockAct(deps, store.act.id, store.act.revision);
  assert.equal(store.act.status, "posted");
  settleCancelling(port);
  port.opts.cancelReads = 2;
  const r = await unpostStockAct(deps, store.act.id);
  assert.deepEqual(r, { ok: true });
  assert.ok(port.calls.includes("unprocess:11069"));
  assert.equal(port.docs.get(11069).processingState, "UNPROCESSED");
  assert.ok(commands.calls.includes("markUnposted"));
  assert.equal(store.act.status, "pending");
});

test("отмена проведения, которая не доходит до UNPROCESSED, — ошибка, статус не меняется", async () => {
  const { store, port, commands, deps } = await sentAct();
  await postStockAct(deps, store.act.id, store.act.revision);
  settleCancelling(port);
  port.opts.cancelReads = 100;
  const r = await unpostStockAct(deps, store.act.id);
  assert.equal(r.ok, false);
  assert.ok(!commands.calls.includes("markUnposted"));
  assert.equal(store.act.status, "posted");
});

test("короткое имя сотрудника для Quick Resto", () => {
  assert.equal(employeeShortName("Sheerly Bot"), "Bot S.");
  assert.equal(employeeShortName("  Иван   Петров "), "Петров И.");
  assert.equal(employeeShortName("Анна"), "Анна");
});

test("I4: плательщик сменился с «Один сотрудник» — перед проведением документ снова «Особый» с причиной", async () => {
  const employees = new Map([["emp-1", { quickrestoId: 45, name: "Sheerly Bot" }]]);
  const { store, port, deps } = await sentAct({ payerPool: "personal", payerKey: "emp-1" }, {}, employees);
  await postStockAct(deps, store.act.id, store.act.revision);
  assert.equal(port.docs.get(11069).customerType, "EMPLOYEE");
  settleCancelling(port);
  port.opts.cancelReads = 0;
  assert.deepEqual(await unpostStockAct(deps, store.act.id), { ok: true });

  store.act.payerPool = "excluded";
  store.act.payerKey = null;
  const r = await postStockAct(deps, store.act.id, store.act.revision);
  assert.equal(r.ok, true);
  const special = port.calls.lastIndexOf("special:11069:7");
  const processed = port.calls.lastIndexOf("process:11069");
  assert.ok(special >= 0 && special < processed, "«Особый» до проведения");
  const doc = port.docs.get(11069);
  assert.equal(doc.customerType, "SPECIAL");
  assert.equal(doc.operator, null);
  assert.equal(doc.discardReason.id, 7);
  assert.equal(doc.customerName, "Прочее");
});

test("I4: «Особый» документ при плательщике не-сотруднике не переписывается", async () => {
  const { store, port, deps } = await sentAct({ payerPool: "shared" });
  await postStockAct(deps, store.act.id, store.act.revision);
  assert.ok(!port.calls.some((c) => c.startsWith("special:") || c.startsWith("customer:")));
});

test("финальное ревью п. 1: отмена проведения акта другого заведения — отказ до Quick Resto", async () => {
  const { store, port, deps } = await sentAct();
  assert.equal((await postStockAct(deps, store.act.id, store.act.revision)).ok, true);
  port.calls.length = 0;
  const foreign = { ...deps, scope: { accountId: "acc", venueId: "другое" } };
  const r = await unpostStockAct(foreign, store.act.id);
  assert.deepEqual(r, { ok: false, error: "Акт не найден" });
  assert.deepEqual(port.calls, [], "Quick Resto не вызывается");
  assert.equal(store.act.status, "posted");
  const otherAccount = { ...deps, scope: { accountId: "чужой", venueId: "ven" } };
  assert.deepEqual(await unpostStockAct(otherAccount, store.act.id), { ok: false, error: "Акт не найден" });
  assert.deepEqual(port.calls, []);
});

test("финальное ревью п. 1: проведение акта другого заведения — отказ до команды и Quick Resto", async () => {
  const { store, port, commands, deps } = await sentAct();
  port.calls.length = 0;
  const r = await postStockAct({ ...deps, scope: { accountId: "acc", venueId: "другое" } }, store.act.id, store.act.revision);
  assert.deepEqual(r, { ok: false, error: "Акт не найден" });
  assert.ok(!commands.calls.includes("markPosting"));
  assert.deepEqual(port.calls, []);
  assert.equal(store.act.status, "pending");
});

test("финальное ревью п. 4: после отмены проведения журнал «Списаний» обновляется", async () => {
  const { store, port, deps, refreshed } = await sentAct();
  settleCancelling(port);
  assert.equal((await postStockAct(deps, store.act.id, store.act.revision)).ok, true);
  assert.deepEqual(refreshed, []);
  assert.deepEqual(await unpostStockAct(deps, store.act.id), { ok: true });
  assert.equal(store.act.status, "pending");
  assert.deepEqual(refreshed, [SCOPE]);
});

test("финальное ревью п. 4: сбой обновления журнала не ломает отмену проведения", async () => {
  const { store, port, deps } = await sentAct();
  settleCancelling(port);
  await postStockAct(deps, store.act.id, store.act.revision);
  const failing = {
    ...deps,
    followUp: {
      ...deps.followUp,
      async refreshJournal() {
        throw new Error("Supabase недоступен");
      },
    },
  };
  assert.deepEqual(await unpostStockAct(failing, store.act.id), { ok: true });
  assert.equal(store.act.status, "pending");
});

test("финальное ревью п. 11: плательщик записывается только вместе с началом проведения", async () => {
  const employees = new Map([["emp-1", { quickrestoId: 45, name: "Sheerly Bot" }]]);
  const { store, port, deps } = await sentAct({}, {}, employees);
  const stale = await postStockAct(deps, store.act.id, store.act.revision - 1, { pool: "personal", key: "emp-1" });
  assert.equal(stale.ok, false);
  assert.match(stale.error, /Акт изменили/);
  assert.equal(store.act.payerPool, null, "отказ в проведении не меняет плательщика");
  assert.ok(!port.calls.some((c) => c.startsWith("process:")));

  const r = await postStockAct(deps, store.act.id, store.act.revision, { pool: "personal", key: "emp-1" });
  assert.equal(r.ok, true);
  assert.equal(store.act.payerPool, "personal");
  assert.equal(store.act.payerKey, "emp-1");
  assert.ok(port.calls.includes("customer:11069:45:Bot S."), "выбранный при проведении сотрудник уходит в Quick Resto");
});

// ---------------------------------------------------------------------------
// Приготовление
// ---------------------------------------------------------------------------

const SUGAR = { componentId: 90, name: "Сахар / Песок", unitName: "кг", quantity: 0.00778, storeQuantity: 0.005 };
const WATER = { componentId: 2638, name: "Вода из фильтра", quantity: 0.00667, storeQuantity: 5 };

/** Отказ до начала проведения: статус и команды не тронуты, в Quick Resto ничего не провели. */
function assertRefusedBeforePosting({ store, port, commands, followed }, revision) {
  assert.equal(store.act.status, "pending", "акт остаётся «Ждёт проведения»");
  assert.equal(store.act.revision, revision);
  assert.equal(store.act.lastError, null);
  assert.deepEqual(commands.calls, [], "команда проведения не вызывалась");
  assert.equal(port.calls.filter((c) => c.startsWith("process:")).length, 0);
  assert.ok(!store.calls.some((c) => c.op === "setLastError"));
  assert.equal(followed.length, 0);
}

test("приготовление без техкарты (пустой расход) — отказ до проведения, акт остаётся «Ждёт проведения»", async () => {
  const sent = await sentAct(makeCookingAct(), { cooking: true, components: [] });
  const revision = sent.store.act.revision;
  const r = await postStockAct(sent.deps, sent.store.act.id, revision);
  assert.deepEqual(r, {
    ok: false,
    error: "У позиции нет техкарты в Quick Resto — проверьте техкарту и проведите ещё раз",
  });
  assertRefusedBeforePosting(sent, revision);
});

test("приготовление без техкарты в одном из документов — ни один документ не проводится", async () => {
  const sent = await sentAct(
    makeCookingAct({
      lines: [
        line({ id: "l1", product: 1231, quantity: 0.01, reason: null, store: 1, kind: "semi_finished" }),
        line({ id: "l2", product: 1232, quantity: 1, reason: null, store: 2, kind: "semi_finished" }),
      ],
    }),
    { cooking: true, components: (doc) => (doc.store.id === 2 ? [] : [WATER]) },
  );
  const revision = sent.store.act.revision;
  const r = await postStockAct(sent.deps, sent.store.act.id, revision);
  assert.equal(r.ok, false);
  assert.match(r.error, /нет техкарты/);
  assertRefusedBeforePosting(sent, revision);
  assert.ok(sent.store.act.docs.every((d) => !d.processed));
});

test("приготовление: в одном черновике позиция с техкартой и позиция без неё — отказ по названию позиции", async () => {
  const sent = await sentAct(
    makeCookingAct({
      lines: [
        line({ id: "l1", product: 1231, quantity: 0.01, reason: null, kind: "semi_finished", name: "Сахарный сироп" }),
        line({ id: "l2", product: 1232, quantity: 1, reason: null, kind: "dish", name: "Негрони" }),
      ],
    }),
    // Расход черновика не пуст — его дала позиция с техкартой.
    { cooking: true, components: [WATER], routeCards: { 1232: [] } },
  );
  const revision = sent.store.act.revision;
  const r = await postStockAct(sent.deps, sent.store.act.id, revision);
  assert.deepEqual(r, { ok: false, error: "У позиции «Негрони» нет техкарты в Quick Resto" });
  assert.deepEqual(
    sent.port.calls.filter((c) => c.startsWith("routeCard:")),
    ["routeCard:1231", "routeCard:1232"],
    "техкарта — по разу на позицию",
  );
  assertRefusedBeforePosting(sent, revision);
});

test("приготовление: техкарта не прочиталась — отказ с текстом сбоя Quick Resto, проведение не начато", async () => {
  const sent = await sentAct(makeCookingAct(), {
    cooking: true,
    components: [WATER],
    failRouteCard: new Error("Quick Resto request timed out after 20s"),
  });
  const revision = sent.store.act.revision;
  const r = await postStockAct(sent.deps, sent.store.act.id, revision);
  assert.deepEqual(r, { ok: false, error: "Quick Resto не ответил вовремя" });
  assertRefusedBeforePosting(sent, revision);
});

test("приготовление: расход не разобран (null) — «не удалось проверить состав», проведение не начато", async () => {
  const sent = await sentAct(makeCookingAct(), { cooking: true, components: null });
  const revision = sent.store.act.revision;
  const r = await postStockAct(sent.deps, sent.store.act.id, revision);
  assert.deepEqual(r, { ok: false, error: "Не удалось проверить состав в Quick Resto — попробуйте ещё раз" });
  assertRefusedBeforePosting(sent, revision);
});

test("приготовление с неразобранным расходом всё равно отменяет проведение (чтение не ломается)", async () => {
  const { store, port, deps } = await sentAct(makeCookingAct(), { cooking: true, components: [WATER] });
  assert.equal((await postStockAct(deps, store.act.id, store.act.revision)).ok, true);
  port.opts.components = null;
  assert.deepEqual(await unpostStockAct(deps, store.act.id), { ok: true });
  assert.equal(store.act.status, "pending");
});

test("приготовление с расходом — проводится, нехватка по компоненту, корреспондент не трогается", async () => {
  const { store, port, commands, deps, followed } = await sentAct(makeCookingAct(), {
    cooking: true,
    components: [SUGAR, WATER],
  });
  const r = await postStockAct(deps, store.act.id, store.act.revision);
  assert.deepEqual(r, {
    ok: true,
    shortages: [{ name: "Сахар / Песок", unitName: "кг", before: 0.005, after: -0.00278 }],
    notice: null,
  });
  assert.ok(port.calls.includes("process:11069"));
  assert.ok(!port.calls.some((c) => c.startsWith("customer:") || c.startsWith("special:")));
  assert.equal(store.act.status, "posted");
  assert.ok(commands.calls.includes("markPosted"));
  assert.equal(followed.length, 0, "журнал «Списаний» после приготовления не обновляется");
});

test("приготовление: нехватка меньше точности Quick Resto (5 знаков) — не нехватка", async () => {
  const tiny = { ...SUGAR, quantity: 0.30001, storeQuantity: 0.300006 };
  const { store, deps } = await sentAct(makeCookingAct(), { cooking: true, components: [tiny, WATER] });
  const r = await postStockAct(deps, store.act.id, store.act.revision);
  assert.deepEqual(r, { ok: true, shortages: [], notice: null });
});

test("приготовление: отмена проведения — сразу UNPROCESSED, акт ждёт проведения", async () => {
  const { store, port, deps } = await sentAct(makeCookingAct(), { cooking: true, components: [WATER] });
  assert.equal((await postStockAct(deps, store.act.id, store.act.revision)).ok, true);
  const r = await unpostStockAct(deps, store.act.id);
  assert.deepEqual(r, { ok: true });
  assert.ok(port.calls.includes("unprocess:11069"));
  assert.equal(store.act.status, "pending");
  assert.equal(port.docs.get(11069).processingState, "UNPROCESSED");
});

/** Приготовление на двух складах: сироп (склад 1) и негрони (склад 2). */
function twoStoreCooking() {
  return makeCookingAct({
    lines: [
      line({ id: "l1", product: 1231, quantity: 0.01, reason: null, store: 1, kind: "semi_finished", name: "Сахарный сироп" }),
      line({ id: "l2", product: 1232, quantity: 1, reason: null, store: 2, kind: "dish", name: "Негрони" }),
    ],
  });
}

test("финальное ревью II п. 3: повтор «проводится» проверяет техкарты только у непроведённых черновиков", async () => {
  const sent = await sentAct(twoStoreCooking(), { cooking: true, components: [WATER], failProcess: new Set([11070]) });
  const first = await postStockAct(sent.deps, sent.store.act.id, sent.store.act.revision);
  assert.equal(first.ok, false);
  assert.equal(sent.store.act.status, "posting");
  // Техкарту сиропа убрали уже после проведения его черновика: повтору она не нужна.
  sent.port.opts.failProcess = new Set();
  sent.port.opts.routeCards = { 1231: [] };
  const before = sent.port.calls.length;
  const retry = await postStockAct(sent.deps, sent.store.act.id, sent.store.act.revision);
  assert.equal(retry.ok, true);
  assert.deepEqual(
    sent.port.calls.slice(before).filter((c) => c.startsWith("routeCard:")),
    ["routeCard:1232"],
    "техкарта — только у позиции непроведённого черновика",
  );
  assert.equal(sent.store.act.status, "posted");
});

test("финальное ревью II п. 3: все черновики уже проведены — повтор не читает Quick Resto до проведения", async () => {
  const sent = await sentAct(makeCookingAct(), { cooking: true, components: [WATER] });
  const markPosted = sent.commands.markPosted;
  sent.commands.markPosted = async () => {
    throw new Error("Supabase недоступен");
  };
  const first = await postStockAct(sent.deps, sent.store.act.id, sent.store.act.revision);
  assert.equal(first.ok, false);
  assert.equal(sent.store.act.status, "posting");
  assert.ok(sent.store.act.docs.every((d) => d.processed));
  sent.commands.markPosted = markPosted;
  const before = sent.port.calls.length;
  const retry = await postStockAct(sent.deps, sent.store.act.id, sent.store.act.revision);
  assert.equal(retry.ok, true);
  assert.deepEqual(sent.port.calls.slice(before), [], "ни чтений, ни техкарт, ни проведения");
  assert.equal(sent.store.act.status, "posted");
});

test("финальное ревью II п. 3: отказ повтора «проводится» пишется в last_error", async () => {
  const sent = await sentAct(twoStoreCooking(), { cooking: true, components: [WATER], failProcess: new Set([11070]) });
  await postStockAct(sent.deps, sent.store.act.id, sent.store.act.revision);
  assert.equal(sent.store.act.status, "posting");
  sent.port.opts.failProcess = new Set();
  sent.port.opts.routeCards = { 1232: [] };
  const retry = await postStockAct(sent.deps, sent.store.act.id, sent.store.act.revision);
  assert.deepEqual(retry, { ok: false, error: "У позиции «Негрони» нет техкарты в Quick Resto" });
  assert.equal(sent.store.act.lastError, retry.error, "карточка показывает нынешнюю причину");
  assert.equal(sent.store.act.status, "posting");
});

test("финальное ревью II п. 4: устаревшая карточка приготовления — отказ базы до чтений Quick Resto", async () => {
  const sent = await sentAct(makeCookingAct(), { cooking: true, components: [WATER] });
  const revision = sent.store.act.revision;
  const before = sent.port.calls.length;
  const r = await postStockAct(sent.deps, sent.store.act.id, revision - 1);
  assert.deepEqual(r, { ok: false, error: "Акт изменили — обновите карточку и проверьте" });
  assert.equal(sent.port.calls.length, before);
  assertRefusedBeforePosting(sent, revision);
});

test("финальное ревью II п. 4: правка приготовления не дошла до Quick Resto — отказ до чтений", async () => {
  const sent = await sentAct(makeCookingAct(), { cooking: true, components: [WATER] });
  sent.store.act.revision += 1; // правка сохранена, черновик ещё старый
  const before = sent.port.calls.length;
  const r = await postStockAct(sent.deps, sent.store.act.id, sent.store.act.revision);
  assert.deepEqual(r, {
    ok: false,
    error: "Правка ещё не дошла до Quick Resto — подождите минуту и попробуйте снова",
  });
  assert.equal(sent.port.calls.length, before);
  assertRefusedBeforePosting(sent, sent.store.act.revision);
});

test("финальное ревью II п. 9: строки техкарты, которые не разобрать, проведению не мешают", async () => {
  const sent = await sentAct(makeCookingAct(), {
    cooking: true,
    components: [WATER],
    routeCards: { 1231: [{ cardProduct: null, cardProductQty: "?" }] },
  });
  const r = await postStockAct(sent.deps, sent.store.act.id, sent.store.act.revision);
  assert.equal(r.ok, true);
  assert.equal(sent.store.act.status, "posted");
});

test("финальное ревью II п. 5: позиция без связи с Quick Resto — свой отказ, не «нет техкарты»", async () => {
  const sent = await sentAct(makeCookingAct(), { cooking: true, components: [WATER] });
  sent.store.act.lines[0].productExternalId = null; // связь пропала после отправки
  const revision = sent.store.act.revision;
  const r = await postStockAct(sent.deps, sent.store.act.id, revision);
  assert.deepEqual(r, {
    ok: false,
    error: "Позиция «Сахарный сироп» не связана с Quick Resto — синхронизируйте номенклатуру",
  });
  assertRefusedBeforePosting(sent, revision);
});

test("финальное ревью II п. 12: отмена проведения приготовления не обновляет журнал «Списаний»", async () => {
  const { store, deps, refreshed } = await sentAct(makeCookingAct(), { cooking: true, components: [WATER] });
  assert.equal((await postStockAct(deps, store.act.id, store.act.revision)).ok, true);
  assert.deepEqual(await unpostStockAct(deps, store.act.id), { ok: true });
  assert.deepEqual(refreshed, []);
});
