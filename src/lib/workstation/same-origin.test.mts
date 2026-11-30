import { test } from "node:test";
import assert from "node:assert/strict";
import { crossSite } from "./same-origin.ts";

const req = (init: Record<string, string>) => ({ headers: new Headers(init) });

test("свой сайт: same-origin и Origin совпадает с host", () => {
  assert.equal(crossSite(req({ "sec-fetch-site": "same-origin", origin: "https://app.example.ru", host: "app.example.ru" })), false);
});

test("без Sec-Fetch-Site и Origin (старый браузер, curl) — пропускаем", () => {
  assert.equal(crossSite(req({ host: "app.example.ru" })), false);
});

test("чужой сайт по Sec-Fetch-Site отклоняем", () => {
  assert.equal(crossSite(req({ "sec-fetch-site": "cross-site", host: "app.example.ru" })), true);
  assert.equal(crossSite(req({ "sec-fetch-site": "same-site", host: "app.example.ru" })), true);
  assert.equal(crossSite(req({ "sec-fetch-site": "none", host: "app.example.ru" })), true);
});

test("Origin другого хоста отклоняем", () => {
  assert.equal(crossSite(req({ origin: "https://evil.example.com", host: "app.example.ru" })), true);
  assert.equal(crossSite(req({ origin: "https://app.example.ru:8443", host: "app.example.ru" })), true);
});

test("за прокси сравниваем с x-forwarded-host", () => {
  assert.equal(
    crossSite(req({ origin: "https://app.example.ru", host: "10.0.0.5:3000", "x-forwarded-host": "app.example.ru" })),
    false,
  );
  assert.equal(
    crossSite(req({ origin: "http://10.0.0.5:3000", host: "10.0.0.5:3000", "x-forwarded-host": "app.example.ru" })),
    true,
  );
});

test("битый Origin или нет host — отклоняем", () => {
  assert.equal(crossSite(req({ origin: "not a url", host: "app.example.ru" })), true);
  assert.equal(crossSite(req({ origin: "null", host: "app.example.ru" })), true);
  assert.equal(crossSite(req({ origin: "https://app.example.ru" })), true);
});
