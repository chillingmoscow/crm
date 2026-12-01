/* Service worker приложения. Отдаётся статикой из /public.
 *
 * 1. Web Push: показывает нативную плашку из payload'а диспетчера и открывает
 *    link по клику. Регистрирует клиент (use-push-subscription).
 * 2. Рабочая станция без интернета (только просмотр): станция регистрирует его
 *    всегда (workstation-mode). Кэшируется ТОЛЬКО:
 *    - `/_next/static/*` — неизменяемые файлы сборки, адрес меняется с версией
 *      (сначала кэш, потом сеть);
 *    - переходы на «Главную» станции и «Резервы» — только если сервер пометил
 *      ответ заголовком `x-station-offline: 1` (middleware ставит его только
 *      в сессии станции). Сначала сеть; без связи — последняя сохранённая
 *      страница. Ответ без пометки (обычный вход, вход закончился, редирект)
 *      стирает сохранённые страницы.
 *    API, server actions (POST), картинки и прочие страницы не трогаем —
 *    они идут в сеть как без service worker. Пока в браузере нет кэша
 *    страниц станции (обычный пользователь с push), статику тоже не трогаем
 *    и кэшей не создаём (`shouldIntercept`, `cachedPage`).
 *
 * Чистые функции (`stationOfflineRoute`, `shouldIntercept`, `stationPageKey`, `staticUrlsInHtml`)
 * проверяет src/lib/workstation/sw-rules.test.mts.
 */

const OFFLINE_VERSION = "v1";
const STATIC_CACHE = "station-static-" + OFFLINE_VERSION;
const PAGES_CACHE = "station-pages-" + OFFLINE_VERSION;
const STATION_CACHES = [STATIC_CACHE, PAGES_CACHE];
/** Пометка сервера: эта страница — сессия станции, её можно сохранить. */
const STATION_HEADER = "x-station-offline";
/** Когда страница сохранена (часы браузера) — служебный заголовок в кэше. */
const CACHED_AT_HEADER = "x-station-cached-at";
/** Страницы, которые станция открывает без связи. */
const OFFLINE_PAGES = ["/station", "/crm/hall"];
/** Служебная запись в кэше страниц: кто вошёл на станции. */
const OWNER_KEY = "/__station-owner";
const STATIC_LIMIT = 600;
const PAGES_LIMIT = 12;
/** Ответы, при которых сервер есть, но страницы не отдал (выкатка): показать сохранённую. */
const GATEWAY_ERRORS = [502, 503, 504];

/**
 * Что делать с запросом: "static" — файл сборки, "page" — страница станции,
 * null — не трогать (сеть как обычно).
 */
function stationOfflineRoute(method, mode, url, origin) {
  if (method !== "GET") return null;
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.origin !== origin) return null;
  if (u.pathname.startsWith("/_next/static/")) return "static";
  if (mode === "navigate" && OFFLINE_PAGES.includes(u.pathname)) return "page";
  return null;
}

/**
 * Перехватывать ли запрос. Файлы сборки — только когда этот браузер уже
 * станция (`stationOn === true`, есть кэш страниц станции): у обычного
 * пользователя (Web Push) service worker статику не трогает вовсе, и пока
 * неизвестно (worker только проснулся) — тоже нет. Страницы станции —
 * всегда: обработчик сам проверит кэш и без него просто сходит в сеть.
 */
function shouldIntercept(route, stationOn) {
  if (route === "static") return stationOn === true;
  return route === "page";
}

/** Ключ страницы в кэше: адрес без служебного `_rsc` и якоря. */
function stationPageKey(url) {
  const u = new URL(url);
  u.searchParams.delete("_rsc");
  u.hash = "";
  return u.origin + u.pathname + (u.searchParams.toString() ? "?" + u.searchParams.toString() : "");
}

/** Файлы сборки, на которые ссылается страница: сохранить их вместе с ней. */
function staticUrlsInHtml(html) {
  const found = new Set();
  const re = /\/_next\/static\/[^"'\s)\\<>]+/g;
  let m;
  while ((m = re.exec(html)) !== null) found.add(m[0]);
  return [...found];
}

async function trim(cacheName, limit, keep) {
  const cache = await caches.open(cacheName);
  const keys = (await cache.keys()).filter((r) => !keep || !keep(r));
  // keys() — в порядке добавления: первыми уходят самые старые.
  for (let i = 0; i < keys.length - limit; i += 1) await cache.delete(keys[i]);
}

/**
 * Этот браузер — станция (есть кэш страниц станции). Кэш в памяти worker'а —
 * для синхронного решения в `fetch`; `null` — ещё не проверили (worker только
 * проснулся), тогда статику не перехватываем.
 */
let stationOn = null;

async function stationMode() {
  const on = await caches.has(PAGES_CACHE);
  stationOn = on;
  return on;
}

async function dropPages() {
  await caches.delete(PAGES_CACHE);
  stationOn = false;
}

async function precache(urls) {
  if (!(await stationMode())) return;
  const cache = await caches.open(STATIC_CACHE);
  const origin = self.location.origin;
  for (const raw of urls) {
    let u;
    try {
      u = new URL(raw, origin);
    } catch {
      continue;
    }
    if (u.origin !== origin || !u.pathname.startsWith("/_next/static/")) continue;
    if (await cache.match(u.href)) continue;
    try {
      const res = await fetch(u.href, { credentials: "same-origin" });
      if (res.ok && res.type === "basic") await cache.put(u.href, res);
    } catch {
      // сеть пропала — сохраним при следующем заходе
    }
  }
  await trim(STATIC_CACHE, STATIC_LIMIT);
}

async function staticFirst(event) {
  const { request } = event;
  try {
    const hit = await caches.match(request, { cacheName: STATIC_CACHE });
    if (hit) return hit;
  } catch {
    // кэш недоступен — просто сеть
  }
  const res = await fetch(request);
  if (res.ok && res.type === "basic") {
    const copy = res.clone();
    // Только на станции: у обычных пользователей (push) статику не копим.
    event.waitUntil(
      stationMode()
        .then(async (on) => {
          if (!on) return;
          const cache = await caches.open(STATIC_CACHE);
          await cache.put(request, copy);
        })
        .catch(() => {}),
    );
  }
  return res;
}

/** resultingClientId страницы → когда сохранена копия, которую ей отдали без связи. */
const fromCache = new Map();

async function cachedPage(request, clientId) {
  // Не станция — сохранённого нет; caches.open создал бы пустой кэш (и «станцию»).
  if (!(await caches.has(PAGES_CACHE))) return null;
  const cache = await caches.open(PAGES_CACHE);
  let hit = await cache.match(stationPageKey(request.url), { ignoreVary: true });
  if (!hit) {
    // Та же страница с другими параметрами (?date=, ?view=) — последняя сохранённая.
    const path = new URL(request.url).pathname;
    const keys = (await cache.keys()).filter((r) => new URL(r.url).pathname === path);
    if (keys.length) hit = await cache.match(keys[keys.length - 1], { ignoreVary: true });
  }
  if (hit && clientId) {
    const at = Number(hit.headers.get(CACHED_AT_HEADER));
    fromCache.set(clientId, Number.isFinite(at) && at > 0 ? at : Date.now());
    if (fromCache.size > 50) fromCache.delete(fromCache.keys().next().value);
  }
  return hit || null;
}

async function savePage(request, res) {
  const html = await res.clone().text();
  const headers = new Headers(res.headers);
  headers.delete("vary");
  headers.delete("set-cookie");
  headers.set(CACHED_AT_HEADER, String(Date.now()));
  const cache = await caches.open(PAGES_CACHE);
  stationOn = true;
  const key = stationPageKey(request.url);
  await cache.delete(key);
  await cache.put(key, new Response(html, { status: res.status, statusText: res.statusText, headers }));
  await trim(PAGES_CACHE, PAGES_LIMIT, (r) => new URL(r.url).pathname === OWNER_KEY);
  await precache(staticUrlsInHtml(html));
}

async function stationPage(event) {
  const { request } = event;
  const clientId = event.resultingClientId || "";
  let res;
  try {
    res = await fetch(request);
  } catch (error) {
    const hit = await cachedPage(request, clientId).catch(() => null);
    if (hit) return hit;
    throw error;
  }
  if (res.type === "opaqueredirect" || (res.ok && res.headers.get(STATION_HEADER) !== "1")) {
    // Не страница станции (вход закончился, обычный вход, редирект) — копии стереть.
    event.waitUntil(dropPages().catch(() => {}));
    return res;
  }
  if (res.ok) {
    event.waitUntil(savePage(request, res).catch(() => {}));
    return res;
  }
  if (GATEWAY_ERRORS.includes(res.status)) {
    const hit = await cachedPage(request, clientId).catch(() => null);
    if (hit) return hit;
  }
  return res;
}

if (typeof self !== "undefined" && typeof self.addEventListener === "function") {
  // Worker проснулся: станция ли этот браузер — узнать сразу (до файлов сборки страницы).
  stationMode().catch(() => {});

  self.addEventListener("install", () => {
    // Не ждём закрытия старых вкладок — новый SW активируется сразу.
    self.skipWaiting();
  });

  self.addEventListener("activate", (event) => {
    event.waitUntil(
      (async () => {
        // Кэши прежних версий офлайна — выбросить.
        const names = await caches.keys();
        await Promise.all(
          names
            .filter((n) => n.startsWith("station-") && !STATION_CACHES.includes(n))
            .map((n) => caches.delete(n)),
        );
        // Берём контроль над уже открытыми вкладками без перезагрузки.
        await self.clients.claim();
      })(),
    );
  });

  self.addEventListener("fetch", (event) => {
    const { request } = event;
    const route = stationOfflineRoute(request.method, request.mode, request.url, self.location.origin);
    if (!shouldIntercept(route, stationOn)) return;
    if (route === "static") event.respondWith(staticFirst(event));
    else event.respondWith(stationPage(event));
  });

  self.addEventListener("message", (event) => {
    const data = event.data || {};
    const reply = (msg) => {
      if (event.ports && event.ports[0]) event.ports[0].postMessage(msg);
    };
    if (data.type === "station-owner") {
      // Кто вошёл на станции. Другой человек — чужие страницы стереть; null —
      // это не станция: стереть всё, что сохраняли для станции.
      event.waitUntil(
        (async () => {
          if (!data.userId) {
            await Promise.all(STATION_CACHES.map((n) => caches.delete(n)));
            stationOn = false;
            return;
          }
          const cache = await caches.open(PAGES_CACHE);
          const owner = await cache.match(OWNER_KEY);
          const prev = owner ? await owner.text() : null;
          if (prev !== data.userId) {
            await dropPages();
            const fresh = await caches.open(PAGES_CACHE);
            await fresh.put(OWNER_KEY, new Response(String(data.userId)));
          }
          stationOn = true;
        })().catch(() => {}),
      );
    } else if (data.type === "station-clear") {
      // Вход станции закрыт: сохранённые страницы прошлого входа стереть.
      event.waitUntil(dropPages().catch(() => {}));
    } else if (data.type === "station-precache" && Array.isArray(data.urls)) {
      event.waitUntil(precache(data.urls.slice(0, 300)).catch(() => {}));
    } else if (data.type === "station-page-source") {
      const id = event.source && event.source.id;
      reply({ cachedAt: (id && fromCache.get(id)) || null });
    }
  });

  self.addEventListener("push", (event) => {
    let data = {};
    try {
      data = event.data ? event.data.json() : {};
    } catch {
      data = { title: event.data ? event.data.text() : "Уведомление" };
    }

    const title = data.title || "Уведомление";
    const options = {
      body: data.body || "",
      icon: data.icon || "/icon.svg",
      badge: "/icon.svg",
      // tag: схлопывает дубль-уведомления одной сущности (если передан).
      tag: data.tag || undefined,
      data: { link: data.link || "/" },
    };

    event.waitUntil(self.registration.showNotification(title, options));
  });

  self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const link = (event.notification.data && event.notification.data.link) || "/";

    event.waitUntil(
      self.clients
        .matchAll({ type: "window", includeUncontrolled: true })
        .then((clientList) => {
          // Если приложение уже открыто — фокусируем и навигируем туда.
          for (const client of clientList) {
            if ("focus" in client) {
              client.focus();
              if ("navigate" in client && link) {
                client.navigate(link).catch(() => {});
              }
              return;
            }
          }
          // Иначе открываем новое окно.
          if (self.clients.openWindow) {
            return self.clients.openWindow(link);
          }
        }),
    );
  });
}
