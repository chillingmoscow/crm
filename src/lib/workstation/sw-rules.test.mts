import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// public/sw.js — обычный скрипт без модулей: исполняем его в песочнице без `self`
// (обработчики событий не вешаются) и берём чистые функции из её глобалов.
const source = readFileSync(fileURLToPath(new URL("../../../public/sw.js", import.meta.url)), "utf8");
const sandbox: Record<string, unknown> = { URL, Set, Map };
vm.createContext(sandbox);
// Константы (`const`) в глобалы песочницы не попадают — забираем их последним выражением.
const consts = vm.runInContext(`${source}\n;({ OFFLINE_PAGES, STATION_HEADER })`, sandbox) as {
  OFFLINE_PAGES: string[];
  STATION_HEADER: string;
};

type Route = (method: string, mode: string, url: string, origin: string) => "static" | "page" | null;
const route = sandbox.stationOfflineRoute as Route;
const intercept = sandbox.shouldIntercept as (route: "static" | "page" | null, stationOn: boolean | null) => boolean;
const pageKey = sandbox.stationPageKey as (url: string) => string;
const staticUrls = sandbox.staticUrlsInHtml as (html: string) => string[];

const O = "https://app.example.ru";

test("файлы сборки — из кэша", () => {
  assert.equal(route("GET", "no-cors", `${O}/_next/static/chunks/app-abc123.js`, O), "static");
  assert.equal(route("GET", "cors", `${O}/_next/static/css/1.css`, O), "static");
});

test("переходы на главную станции и «Резервы» — страницы станции", () => {
  assert.equal(route("GET", "navigate", `${O}/station`, O), "page");
  assert.equal(route("GET", "navigate", `${O}/crm/hall?date=2026-12-02&view=list`, O), "page");
});

test("остальное не трогаем: API, действия, RSC, картинки, другие страницы, чужой сайт", () => {
  assert.equal(route("POST", "navigate", `${O}/crm/hall`, O), null, "server action — POST");
  assert.equal(route("POST", "cors", `${O}/station`, O), null);
  assert.equal(route("GET", "cors", `${O}/crm/hall?_rsc=abc`, O), null, "RSC-запрос — не переход");
  assert.equal(route("GET", "cors", `${O}/api/workstation/heartbeat`, O), null);
  assert.equal(route("GET", "navigate", `${O}/api/media?path=x`, O), null);
  assert.equal(route("GET", "no-cors", `${O}/_next/image?url=%2Favatar.png&w=64`, O), null);
  assert.equal(route("GET", "navigate", `${O}/crm/guests`, O), null);
  assert.equal(route("GET", "navigate", `${O}/crm/hall/x`, O), null);
  assert.equal(route("GET", "navigate", `${O}/stationx`, O), null);
  assert.equal(route("GET", "navigate", `${O}/workstation`, O), null);
  assert.equal(route("GET", "navigate", `${O}/dashboard`, O), null);
  assert.equal(route("GET", "no-cors", `https://cdn.example.ru/_next/static/a.js`, O), null);
  assert.equal(route("GET", "navigate", "не адрес", O), null);
});

test("файлы сборки перехватываются только в браузере станции", () => {
  assert.equal(intercept("static", true), true);
  assert.equal(intercept("static", false), false, "обычный пользователь (push): статика идёт мимо worker'а");
  assert.equal(intercept("static", null), false, "worker только проснулся и ещё не знает — не трогаем");
  assert.equal(intercept("page", false), true, "страница станции: обработчик сам проверит кэш");
  assert.equal(intercept(null, true), false);
});

test("кэш страниц открывается только если он уже есть (не станции кэшей не создаём)", () => {
  const body = source.slice(source.indexOf("async function cachedPage"), source.indexOf("async function savePage"));
  assert.ok(body.indexOf("caches.has(PAGES_CACHE)") >= 0 && body.indexOf("caches.has(PAGES_CACHE)") < body.indexOf("await caches.open("));
});

test("ключ страницы — без _rsc и якоря, с остальными параметрами", () => {
  assert.equal(pageKey(`${O}/crm/hall?_rsc=1x&date=2026-12-02#top`), `${O}/crm/hall?date=2026-12-02`);
  assert.equal(pageKey(`${O}/station?_rsc=1`), `${O}/station`);
});

test("файлы сборки из HTML страницы — без повторов", () => {
  const html = `<link rel="stylesheet" href="/_next/static/css/a.css"/><script src="/_next/static/chunks/b.js" async=""></script>
    <script>self.__next_f.push([1,"0:[\\"/_next/static/chunks/c.js\\"]"])</script><script src="/_next/static/chunks/b.js"></script>`;
  assert.deepEqual([...staticUrls(html)].sort(), ["/_next/static/chunks/b.js", "/_next/static/chunks/c.js", "/_next/static/css/a.css"]);
});

test("список страниц и заголовок пометки совпадают с middleware", async () => {
  const paths = await import("./station-paths.ts");
  assert.deepEqual([...consts.OFFLINE_PAGES], [...paths.STATION_OFFLINE_PAGES]);
  assert.equal(consts.STATION_HEADER, paths.STATION_OFFLINE_HEADER);
});
