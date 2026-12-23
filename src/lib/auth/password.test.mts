import { test } from "node:test";
import assert from "node:assert/strict";

import {
  isPasswordAcceptable,
  PASSWORD_DIGIT,
  PASSWORD_LETTER,
  PASSWORD_MIN_LENGTH,
  passwordStrength,
} from "./password.ts";
import { confirmLinkPath, expiredLinkPath, isRateLimited, linkFailure } from "./auth-errors.ts";

test("новый пароль: 8 символов, среди них буква и цифра", () => {
  assert.equal(isPasswordAcceptable("parol123"), true);
  assert.equal(isPasswordAcceptable("пароль12"), true);
  assert.equal(isPasswordAcceptable("1234567a"), true);
  assert.equal(isPasswordAcceptable("parol12"), false);
  assert.equal(isPasswordAcceptable("parolparol"), false);
  assert.equal(isPasswordAcceptable("1234567890"), false);
});

test("пока правило не выполнено, пароль не выше «Слабый»", () => {
  const r = passwordStrength("Abcdefgh!xyz");
  assert.equal(r.level, 1);
  assert.equal(r.unmet, PASSWORD_DIGIT);

  const n = passwordStrength("12345678!");
  assert.equal(n.level, 1);
  assert.equal(n.unmet, PASSWORD_LETTER);

  assert.equal(passwordStrength("ab1").unmet, PASSWORD_MIN_LENGTH);
});

test("выполненные правила — оценка по разнообразию", () => {
  assert.deepEqual(passwordStrength("Abcdefgh!xyz12"), { level: 4, unmet: null });
  assert.deepEqual(passwordStrength("abcdef12"), { level: 2, unmet: null });
  assert.deepEqual(passwordStrength(""), { level: null, unmet: null });
});

test("лимит попыток GoTrue узнаём по статусу, коду и тексту", () => {
  assert.equal(isRateLimited({ status: 429 }), true);
  assert.equal(isRateLimited({ code: "over_email_send_rate_limit" }), true);
  assert.equal(
    isRateLimited({ message: "For security purposes, you can only request this after 42 seconds." }),
    true,
  );
  assert.equal(isRateLimited({ status: 400, message: "Invalid login credentials" }), false);
  assert.equal(isRateLimited(null), false);
});

test("сбой связи и лимит — не повод называть ссылку устаревшей", () => {
  assert.equal(linkFailure({ name: "AuthRetryableFetchError", status: 0 }), "retry");
  assert.equal(linkFailure({ status: 503 }), "retry");
  assert.equal(linkFailure({ status: 429 }), "retry");
  assert.equal(linkFailure({ status: 403, code: "otp_expired" }), "expired");
});

test("повтор ссылки: параметры переживают экран «Не удалось проверить»", () => {
  const link = {
    token_hash: "abc123",
    type: "invite",
    next: "/set-password?next=/invite?invitation=1&x=2",
  };
  const url = new URL(confirmLinkPath("/auth/confirm-retry", link), "https://example.com");
  assert.equal(url.pathname, "/auth/confirm-retry");
  assert.deepEqual(Object.fromEntries(url.searchParams), link);
  assert.equal(confirmLinkPath("/auth/confirm", { token_hash: "", next: null }), "/auth/confirm");
});

test("устаревшая ссылка ведёт на страницу с объяснением", () => {
  assert.equal(expiredLinkPath("invite", "/set-password?next=/invite"), "/set-password?error=expired");
  assert.equal(expiredLinkPath("magiclink", "/invite?invitation=1"), "/set-password?error=expired");
  assert.equal(expiredLinkPath("recovery", "/dashboard"), "/reset-password?error=expired");
  assert.equal(expiredLinkPath(null, "/reset-password"), "/reset-password?error=expired");
  assert.equal(expiredLinkPath(null, "/email-confirmed"), "/email-confirmed?error=expired");
  assert.equal(expiredLinkPath(null, "/dashboard"), null);
});
