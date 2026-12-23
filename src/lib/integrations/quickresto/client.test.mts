import { test } from "node:test";
import assert from "node:assert/strict";

import {
  loginQuickRestoBackOffice,
  processInventoryDocumentBackOffice,
  quickRestoFetch,
  selectInventoryItemsBackOffice,
  readInventoryDocument,
  updateInventoryItemBackOffice,
  callQuickRestoBackOfficeData,
  createInventoryItemBackOffice,
  QuickRestoRateLimitError,
  listRouteCardBackOffice,
} from "./client.ts";

const URL_UNDER_TEST = "https://id.quickresto.ru/realms/QR/protocol/openid-connect/auth";

test("inventory item update retries a rejected 429 with the same absolute quantity", async (t) => {
  const bodies: string[] = [];
  t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => {
    bodies.push(String(init.body));
    return Promise.resolve(bodies.length === 1
      ? new Response("nginx", { status: 429, headers: { "Retry-After": "0" } })
      : Response.json({ id: 42, actualAmount: 1.6 }));
  });
  const result = await updateInventoryItemBackOffice({
    layerName: "rate-limit-item", authorization: "Bearer hidden", documentId: 7,
    item: { id: 42, actualAmount: 0 }, actualAmount: 1.6,
  });
  assert.equal(result.actualAmount, 1.6);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0], bodies[1]);
});

test("inventory item creates are spaced so nginx does not answer 429", async (t) => {
  const times: number[] = [];
  t.mock.method(globalThis, "fetch", () => {
    times.push(Date.now());
    return Promise.resolve(Response.json({ id: times.length }));
  });
  for (let index = 0; index < 3; index += 1) {
    await createInventoryItemBackOffice({
      layerName: "paced-create", authorization: "Bearer hidden", documentId: 7,
      sample: { product: { id: index } } as never,
    });
  }
  assert.equal(times.length, 3);
  for (let index = 1; index < times.length; index += 1) {
    assert.ok(times[index] - times[index - 1] >= 290, `gap ${times[index] - times[index - 1]} ms`);
  }
});

test("public inventory read recovers from nginx 429", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", () => Promise.resolve(++calls === 1
    ? new Response("nginx", { status: 429, headers: { "Retry-After": "0" } })
    : Response.json({ id: 7, processed: false })));
  assert.equal((await readInventoryDocument({
    layerName: "rate-limit-public", login: "api", password: "hidden", objectId: 7,
  })).id, 7);
  assert.equal(calls, 2);
});

test("document creation is not replayed and hides the nginx response", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", () => {
    calls += 1;
    return Promise.resolve(new Response("Bearer leaked-token nginx", { status: 429 }));
  });
  await assert.rejects(() => callQuickRestoBackOfficeData({
    layerName: "rate-limit-create", authorization: "Bearer hidden",
    path: "warehouse.inventory.document.v2/create", body: { invoiceDate: 0 },
  }), (error: Error) => {
    assert.ok(error instanceof QuickRestoRateLimitError);
    assert.doesNotMatch(error.message, /leaked-token|nginx/);
    return true;
  });
  assert.equal(calls, 1);
});

function networkTypeError(code: string, message = `connect ${code}`) {
  return new TypeError("fetch failed", { cause: { code, message } });
}

test("quickRestoFetch: ретраит сетевую ошибку и возвращает ответ со 2-й попытки", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", () => {
    calls += 1;
    if (calls === 1) throw networkTypeError("ECONNRESET");
    return Promise.resolve(new Response("ok", { status: 200 }));
  });

  const response = await quickRestoFetch(URL_UNDER_TEST, { method: "GET" });

  assert.equal(response.status, 200);
  assert.equal(calls, 2);
});

test("quickRestoFetch: после 3 неудачных попыток кидает сообщение с хостом и кодом", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", () => {
    calls += 1;
    return Promise.reject(networkTypeError("ECONNREFUSED"));
  });

  await assert.rejects(
    () => quickRestoFetch(URL_UNDER_TEST, { method: "GET" }),
    (error: Error) => {
      assert.match(
        error.message,
        /Quick Resto: не удалось соединиться с id\.quickresto\.ru \(ECONNREFUSED\)/,
      );
      return true;
    },
  );
  assert.equal(calls, 3);
});

test("quickRestoFetch: TLS-ошибку не ретраит", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", () => {
    calls += 1;
    return Promise.reject(networkTypeError("CERT_HAS_EXPIRED", "certificate has expired"));
  });

  await assert.rejects(
    () => quickRestoFetch(URL_UNDER_TEST, { method: "GET" }),
    /\(CERT_HAS_EXPIRED\)/,
  );
  assert.equal(calls, 1);
});

test("quickRestoFetch: HTTP-статус не считается сетевой ошибкой — ответ возвращается как есть", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", () => {
    calls += 1;
    return Promise.resolve(new Response("boom", { status: 500 }));
  });

  const response = await quickRestoFetch(URL_UNDER_TEST, { method: "GET" });
  assert.equal(response.status, 500);
  assert.equal(calls, 1);
});

test("back-office read: 401 does not expose response body or token", async (t) => {
  t.mock.method(globalThis, "fetch", () =>
    Promise.resolve(new Response("Bearer leaked-token", { status: 401 })),
  );
  await assert.rejects(
    () => selectInventoryItemsBackOffice({ layerName: "example", authorization: "Bearer real-token", documentId: 1 }),
    (error: Error) => {
      assert.equal(error.message, "Quick Resto back-office auth failed (401)");
      return true;
    },
  );
});

test("Keycloak login exchanges authorization code for a Bearer token", async (t) => {
  let step = 0;
  t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => {
    step += 1;
    if (step === 1) return Promise.resolve(new Response('{"loginAction":"https://id.quickresto.ru/login-one"}', { status: 200 }));
    if (step === 2) return Promise.resolve(new Response('{"loginAction":"https://id.quickresto.ru/login-two"}', { status: 200 }));
    if (step === 3) return Promise.resolve(new Response(null, { status: 302, headers: { Location: "https://example.quickresto.ru/?code=one-time-code" } }));
    assert.match(String(init.body), /grant_type=authorization_code/);
    return Promise.resolve(Response.json({ access_token: "short-lived-token", expires_in: 300 }));
  });
  const result = await loginQuickRestoBackOffice({ layerName: "example", login: "bot@example.com", password: "secret" });
  assert.equal(result.authorization, "Bearer short-lived-token");
  assert.equal(result.expiresInSeconds, 300);
  assert.equal(step, 4);
});

test("Keycloak token exchange error does not expose response secrets", async (t) => {
  let step = 0;
  t.mock.method(globalThis, "fetch", () => {
    step += 1;
    if (step === 1) return Promise.resolve(new Response('{"loginAction":"https://id.quickresto.ru/login-one"}', { status: 200 }));
    if (step === 2) return Promise.resolve(new Response('{"loginAction":"https://id.quickresto.ru/login-two"}', { status: 200 }));
    if (step === 3) return Promise.resolve(new Response(null, { status: 302, headers: { Location: "https://example.quickresto.ru/?code=one-time-code" } }));
    return Promise.resolve(new Response("Bearer leaked-token", { status: 400 }));
  });
  await assert.rejects(
    () => loginQuickRestoBackOffice({ layerName: "example", login: "bot@example.com", password: "secret" }),
    (error: Error) => {
      assert.match(error.message, /token exchange failed \(400\)/);
      assert.doesNotMatch(error.message, /leaked-token|secret/);
      return true;
    },
  );
});

test("back-office action: 403 reports missing permissions without leaking response body", async (t) => {
  t.mock.method(globalThis, "fetch", () =>
    Promise.resolve(new Response("Bearer leaked-token", { status: 403 })),
  );
  await assert.rejects(
    () => processInventoryDocumentBackOffice({ layerName: "example", authorization: "Bearer real-token", documentId: 1 }),
    (error: Error) => {
      assert.match(error.message, /access denied \(403\)/);
      assert.doesNotMatch(error.message, /leaked-token|real-token/);
      return true;
    },
  );
});

test("back-office action: login redirect is classified for token refresh", async (t) => {
  t.mock.method(globalThis, "fetch", () =>
    Promise.resolve(new Response(null, { status: 302, headers: { Location: "https://id.quickresto.ru/login" } })),
  );
  await assert.rejects(
    () => processInventoryDocumentBackOffice({ layerName: "example", authorization: "Bearer real-token", documentId: 1 }),
    /Quick Resto back-office auth failed \(302\)/,
  );
});

// Creation may commit before a connection reset; reconciliation owns the retry.
test("quickRestoFetch: creation does not replay an ambiguous network failure", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", () => {
    calls++;
    throw networkTypeError("ECONNRESET");
  });
  await assert.rejects(() => quickRestoFetch("https://example.quickresto.ru/platform/online/api/create", {
    method: "POST", body: JSON.stringify({ firstName: "QA" }),
  }, { retryNetwork: false }));
  assert.equal(calls, 1);
});

// Заголовки пришли, а тело зависло: без срока оно держало бы очередь Quick Resto минутами.
function stalledBody(signal: AbortSignal) {
  return new Response(new ReadableStream({
    start(controller) {
      signal.addEventListener("abort", () => controller.error(new Error("aborted")));
    },
  }));
}

for (const [name, read] of [
  ["quickRestoFetch", () => quickRestoFetch(URL_UNDER_TEST, {}).then((r) => r.text())],
  ["callQuickRestoBackOfficeData", () => callQuickRestoBackOfficeData({
    layerName: "stalled-body", authorization: "Bearer hidden", path: "front.orders/select",
  })],
] as const) {
  test(`${name}: a response body that never ends is aborted after a minute`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let signal: AbortSignal | undefined;
    t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => {
      signal = init.signal!;
      return Promise.resolve(stalledBody(signal));
    });
    let failed = false;
    const done = read().catch(() => { failed = true; });
    for (let i = 0; i < 20 && !signal; i++) await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r)); // заголовки получены
    t.mock.timers.tick(30_000);
    assert.equal(signal!.aborted, false, "долгие отчёты читаются дольше срока заголовков");
    t.mock.timers.tick(30_000);
    assert.equal(signal!.aborted, true);
    await done;
    assert.equal(failed, true);
  });
}

test("техкарта: строки отдаются как есть, чтение до пустой страницы", async (t) => {
  const pages = [[{ object: { cardProduct: { id: 90 }, cardProductQty: 0.7 } }], [{ cardProduct: null }], []];
  const starts: string[] = [];
  t.mock.method(globalThis, "fetch", (url: string) => {
    starts.push(new URL(url).searchParams.get("start") ?? "");
    return Promise.resolve(Response.json({ ds: pages[starts.length - 1] ?? [] }));
  });
  const rows = await listRouteCardBackOffice({
    layerName: "routecard-rows", authorization: "Bearer hidden", timeZoneOffset: -180,
    productClassName: "x.SemiProduct", productId: 1231,
  });
  // Строку, которую разбор не понял бы, чтение не отбрасывает и не роняет.
  assert.deepEqual(rows, [{ cardProduct: { id: 90 }, cardProductQty: 0.7 }, { cardProduct: null }]);
  assert.deepEqual(starts, ["0", "150", "300"]);
});

test("финальное ревью II п. 13: техкарта на потолке страниц — ошибка, а не обрезанный состав", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", () => {
    calls += 1;
    return Promise.resolve(Response.json([{ cardProduct: { id: calls }, cardProductQty: 1 }]));
  });
  await assert.rejects(
    listRouteCardBackOffice({
      layerName: "routecard-cap", authorization: "Bearer hidden", timeZoneOffset: -180,
      productClassName: "x.SemiProduct", productId: 1231,
    }),
    /Не удалось прочитать техкарту Quick Resto до конца/,
  );
  assert.equal(calls, 20);
});

test("остатки склада читаются одним запросом: на любую «страницу» Quick Resto отдаёт весь список", async () => {
  const { listStoreStockBackOffice } = await import("./client.ts");
  const real = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    urls.push(String(url));
    const rows = [
      { productId: 2376, productQuantityMU: 2 },
      { productId: 2841, productQuantityMU: 0 },
      { productId: 5, productQuantityMU: null },
    ];
    return new Response(JSON.stringify({ ds: rows.map((object) => ({ object })) }), { status: 200 });
  }) as typeof fetch;
  try {
    const stock = await listStoreStockBackOffice({ layerName: "qa", authorization: "Bearer qa", timeZoneOffset: -180, storeExternalId: 16 });
    assert.deepEqual([...stock], [[2376, 2], [2841, 0]]);
    assert.equal(urls.length, 1);
    assert.match(urls[0], /ownerContextId=16/);
  } finally {
    globalThis.fetch = real;
  }
});

test("расход приготовления читается одним запросом: Quick Resto не листает его и отдаёт заново на любой start", async (t) => {
  const { readCookingInvoiceBackOffice } = await import("./client.ts");
  const component = { product: { id: 7 }, productName: "Сахар / Песок", actualAmount: 0.08889, storeQuantity: 2.79975 };
  const calls: Array<{ path: string; start: string | null }> = [];
  t.mock.method(globalThis, "fetch", (url: string) => {
    const u = new URL(url);
    const start = u.searchParams.get("start");
    calls.push({ path: u.pathname, start });
    if (u.pathname.endsWith("/read")) return Promise.resolve(Response.json({ id: 11084, documentNumber: "ПР799" }));
    if (u.pathname.includes("items.cooking.components/select"))
      return Promise.resolve(Response.json({ ds: [{ object: { ...component, id: 0 } }] }));
    return Promise.resolve(Response.json({ ds: start === "0" ? [{ object: { id: 1, actualAmount: 0.1 } }] : [] }));
  });
  const doc = await readCookingInvoiceBackOffice({
    layerName: "cooking-components", authorization: "Bearer hidden", timeZoneOffset: -180, documentId: 11084,
  });
  assert.equal(doc.components.length, 1);
  assert.equal(doc.components[0].actualAmount, 0.08889);
  assert.equal(calls.filter((c) => c.path.includes("items.cooking.components/select")).length, 1);
  assert.equal(doc.invoiceItems.length, 1);
});
