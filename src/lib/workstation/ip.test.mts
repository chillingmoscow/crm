import { test } from "node:test";
import assert from "node:assert/strict";
import { clientIp } from "./ip.ts";

const h = (init: Record<string, string>) => new Headers(init);

test("clientIp предпочитает x-real-ip", () => {
  assert.equal(clientIp(h({ "x-real-ip": "203.0.113.7", "x-forwarded-for": "1.1.1.1, 2.2.2.2" })), "203.0.113.7");
});

test("clientIp берёт последний адрес x-forwarded-for", () => {
  assert.equal(clientIp(h({ "x-forwarded-for": "6.6.6.6, 198.51.100.4" })), "198.51.100.4");
  assert.equal(clientIp(h({ "x-forwarded-for": " 2001:db8::1 " })), "2001:db8::1");
});

test("clientIp отвергает не-адреса", () => {
  assert.equal(clientIp(h({})), null);
  assert.equal(clientIp(h({ "x-real-ip": "evil" })), null);
  assert.equal(clientIp(h({ "x-forwarded-for": "1.2.3.4, " })), null);
  assert.equal(clientIp(h({ "x-real-ip": "1".repeat(100) })), null);
});
