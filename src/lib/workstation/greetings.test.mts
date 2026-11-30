import { test } from "node:test";
import assert from "node:assert/strict";
import { GREETINGS, pickGreeting, tidyPhrase } from "./greetings.ts";

const NBSP = " ";

/** Детерминированный генератор (LCG): прогоны повторяемы. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

test("пулы фраз: 24 общих, 6 «он», 6 «она», без повторов", () => {
  assert.equal(GREETINGS.common.length, 24);
  assert.equal(GREETINGS.male.length, 6);
  assert.equal(GREETINGS.female.length, 6);
  const all = [...GREETINGS.common, ...GREETINGS.male, ...GREETINGS.female];
  assert.equal(new Set(all).size, all.length - 1, "общая у «он» и «она» — одна фраза про «своё дело»");
});

test("«она» не получает мужских фраз", () => {
  const random = seeded(1);
  const maleOnly = GREETINGS.male.filter((p) => !GREETINGS.female.includes(p));
  let last: string | null = null;
  for (let i = 0; i < 1000; i++) {
    const phrase = pickGreeting("female", last, random);
    assert.ok(!maleOnly.includes(phrase), phrase);
    assert.ok(GREETINGS.common.includes(phrase) || GREETINGS.female.includes(phrase), phrase);
    last = phrase;
  }
});

test("«он» не получает женских фраз", () => {
  const random = seeded(2);
  const femaleOnly = GREETINGS.female.filter((p) => !GREETINGS.male.includes(p));
  for (let i = 0; i < 1000; i++) {
    assert.ok(!femaleOnly.includes(pickGreeting("male", null, random)));
  }
});

test("пол не указан — только общие", () => {
  const random = seeded(3);
  for (let i = 0; i < 1000; i++) {
    assert.ok(GREETINGS.common.includes(pickGreeting(null, null, random)));
  }
});

test("подряд одна и та же не повторяется", () => {
  const random = seeded(4);
  let last: string | null = null;
  for (let i = 0; i < 1000; i++) {
    const phrase = pickGreeting(null, last, random);
    assert.notEqual(phrase, last);
    last = phrase;
  }
  // Даже если генератор упорно указывает на последнюю.
  const first = GREETINGS.common[0];
  assert.notEqual(pickGreeting(null, first, () => 0), first);
});

test("крайние значения генератора не выходят за пул", () => {
  assert.ok(GREETINGS.common.includes(pickGreeting(null, null, () => 0)));
  assert.ok(GREETINGS.common.includes(pickGreeting(null, null, () => 0.9999999)));
});

test("tidyPhrase: тире и короткое последнее слово не отрываются", () => {
  const tidy = tidyPhrase("Улыбка — половина сервиса. Вторая половина — ты");
  assert.ok(tidy.includes(`${NBSP}—`));
  assert.ok(tidy.endsWith(`${NBSP}ты`));
  assert.ok(!tidy.includes(" —"));
  assert.equal(tidyPhrase("Сегодня будет хороший вечер"), "Сегодня будет хороший вечер");
  assert.equal(tidyPhrase("Тёплых гостей и тихих проблем"), "Тёплых гостей и тихих проблем");
});
