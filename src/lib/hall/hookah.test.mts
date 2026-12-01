import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HOOKAH_LEAD_MIN,
  HOOKAH_MASTER_CHOICE,
  hookahCardFor,
  hookahMixError,
  hookahMixText,
  hookahRightText,
  showHookahMark,
} from "./hookah.ts";

const r = (extra: Partial<Parameters<typeof showHookahMark>[0]> = {}) => ({
  state: "booked" as const, startMin: 1230, hookah: { prepare: true, mix: "двойное яблоко", handed: false }, ...extra,
});

test("«что приготовить» обязательно, когда кальян к приходу включён", () => {
  assert.equal(hookahMixError(false, ""), null);
  assert.equal(hookahMixError(true, "как всегда"), null);
  assert.match(hookahMixError(true, "") ?? "", /Укажите, что приготовить/);
  assert.match(hookahMixError(true, "   ") ?? "", /Укажите, что приготовить/);
});

test("старые резервы без «что приготовить» — «на выбор мастера»", () => {
  assert.equal(hookahMixText(null), HOOKAH_MASTER_CHOICE);
  assert.equal(hookahMixText("  "), HOOKAH_MASTER_CHOICE);
  assert.equal(hookahMixText(" крепкий "), "крепкий");
});

test("окно напоминания — 15 минут, как на станции", () => {
  assert.equal(HOOKAH_LEAD_MIN, 15);
});

test("отметка на столе: ждём гостей — видна и переданная (её можно снять), как пропуск", () => {
  assert.equal(showHookahMark(r(), 1000, true, true), true);
  assert.equal(showHookahMark(r({ hookah: { prepare: true, mix: null, handed: true } }), 1220, true, true), true);
});

test("гости сели: не передан — метка остаётся, передан — уходит", () => {
  assert.equal(showHookahMark(r({ state: "seated" }), 1300, true, true), true);
  assert.equal(showHookahMark(r({ state: "seated", hookah: { prepare: true, mix: null, handed: true } }), 1300, true, true), false);
});

test("без кальяна, другой день, отменённый резерв — отметки нет", () => {
  assert.equal(showHookahMark(r({ hookah: null }), 1220, true, true), false);
  assert.equal(showHookahMark(r({ hookah: { prepare: false, mix: null, handed: false } }), 1220, true, true), false);
  assert.equal(showHookahMark(r(), 1220, false, true), false);
  assert.equal(showHookahMark(r({ state: "cancelled" }), 1220, true, true), false);
  assert.equal(showHookahMark(r({ state: "no_show" }), 1220, true, true), false);
  assert.equal(showHookahMark(r({ state: "finished" }), 1220, true, true), false);
});

test("следующий резерв стола — только за 15 минут до начала", () => {
  assert.equal(showHookahMark(r(), 1214, true, false), false);
  assert.equal(showHookahMark(r(), 1215, true, false), true);
});

test("карточка стола: резерв в теле важнее следующего", () => {
  const main = r({ state: "seated", startMin: 1100 });
  const next = r({ startMin: 1230 });
  assert.equal(hookahCardFor(main, next, 1225, true), main);
  const handed = r({ state: "seated", hookah: { prepare: true, mix: null, handed: true } });
  assert.equal(hookahCardFor(handed, next, 1225, true), next);
  assert.equal(hookahCardFor(handed, next, 1200, true), null);
  assert.equal(hookahCardFor(null, null, 1200, true), null);
});

test("отказ права из базы — словом «резерв»", () => {
  assert.equal(hookahRightText("Нет права менять брони"), "Нет права менять резервы");
  assert.equal(hookahRightText("Резерв недоступен. Обновите зал"), "Резерв недоступен. Обновите зал");
});
