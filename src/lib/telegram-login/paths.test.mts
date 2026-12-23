import assert from "node:assert/strict";
import test from "node:test";

import { loginPage, TELEGRAM_TRIAL_HREF } from "./paths.ts";

const at = (path: string) => `https://app.example.com${path}`;

test("страница — из Referer, адресу от самой страницы он важнее", () => {
  assert.deepEqual(loginPage(at("/profile"), TELEGRAM_TRIAL_HREF), { path: "/profile", trial: false });
  assert.deepEqual(loginPage(at(TELEGRAM_TRIAL_HREF), "/profile"), { path: "/connect-telegram", trial: true });
  assert.deepEqual(loginPage(at("/connect-telegram"), null), { path: "/connect-telegram", trial: false });
});

test("Referer нет или он без пути — берём адрес от страницы", () => {
  for (const referer of [null, at("/")])
    assert.deepEqual(loginPage(referer, TELEGRAM_TRIAL_HREF), { path: "/connect-telegram", trial: true });
});

test("проба — только на экране подключения; чужие адреса не принимаем", () => {
  assert.deepEqual(loginPage(at("/profile?trial=1"), null), { path: "/profile", trial: false });
  assert.equal(loginPage(at("/dashboard"), TELEGRAM_TRIAL_HREF), null);
  assert.equal(loginPage(null, 5), null);
  assert.equal(loginPage(null, "http://"), null);
});
