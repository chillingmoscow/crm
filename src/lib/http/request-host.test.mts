import { test } from "node:test";
import assert from "node:assert/strict";
import { sameOriginRedirectUrl } from "./request-host.ts";

const h = (init: Record<string, string>) => new Headers(init);
const go = (url: string, headers: Record<string, string>, path = "/workstation") =>
  sameOriginRedirectUrl(new URL(url), h(headers), path).toString();

test("стенд на 127.0.0.1: редирект остаётся на 127.0.0.1, а не на localhost из nextUrl", () => {
  assert.equal(go("http://localhost:4460/crm/hall?x=1", { host: "127.0.0.1:4460" }), "http://127.0.0.1:4460/workstation");
});

test("IPv6-петля тоже возвращается", () => {
  assert.equal(go("http://localhost:4460/a", { host: "[::1]:4460" }), "http://[::1]:4460/workstation");
});

test("браузер и правда на localhost — без изменений", () => {
  assert.equal(go("http://localhost:4460/a", { host: "localhost:4460" }, "/login"), "http://localhost:4460/login");
});

test("прод: адрес сервера не трогаем, заголовкам чужих хостов не верим", () => {
  assert.equal(go("http://0.0.0.0:3000/dashboard", { host: "crm.example.ru" }, "/login"), "http://0.0.0.0:3000/login");
  assert.equal(go("http://localhost:3000/a", { host: "evil.example" }, "/login"), "http://localhost:3000/login");
});

test("другой порт или мусор в Host — адрес из nextUrl как есть", () => {
  assert.equal(go("http://localhost:4460/a", { host: "127.0.0.1:9999" }), "http://localhost:4460/workstation");
  assert.equal(go("http://localhost:4460/a", { host: "127.0.0.1/x" }), "http://localhost:4460/workstation");
  assert.equal(go("http://localhost:4460/a", {}), "http://localhost:4460/workstation");
});
