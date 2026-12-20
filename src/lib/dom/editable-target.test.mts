import { test } from "node:test";
import assert from "node:assert/strict";

import { anyLayerOpen, isEditableTarget, OPEN_LAYER_SELECTOR, type NodeLike } from "./editable-target.ts";

function el(tagName: string, attrs: Record<string, string> = {}, parent: NodeLike | null = null): NodeLike {
  return { tagName, getAttribute: (n) => (n in attrs ? attrs[n] : null), parentElement: parent };
}

test("поля ввода: input, textarea, select", () => {
  assert.equal(isEditableTarget(el("INPUT")), true);
  assert.equal(isEditableTarget(el("input", { type: "search" })), true);
  assert.equal(isEditableTarget(el("TEXTAREA")), true);
  assert.equal(isEditableTarget(el("SELECT")), true);
});

test("редактируемый текст: contenteditable пустой, true, plaintext-only; false — нет", () => {
  assert.equal(isEditableTarget(el("DIV", { contenteditable: "" })), true);
  assert.equal(isEditableTarget(el("DIV", { contenteditable: "true" })), true);
  assert.equal(isEditableTarget(el("DIV", { contenteditable: "plaintext-only" })), true);
  assert.equal(isEditableTarget(el("DIV", { contenteditable: "false" })), false);
});

test("роли поля: combobox, textbox, searchbox", () => {
  assert.equal(isEditableTarget(el("BUTTON", { role: "combobox" })), true);
  assert.equal(isEditableTarget(el("DIV", { role: "textbox" })), true);
  assert.equal(isEditableTarget(el("DIV", { role: "searchbox" })), true);
  assert.equal(isEditableTarget(el("DIV", { role: "button" })), false);
});

test("внутри поля — тоже поле: предок редактируемый", () => {
  const editor = el("DIV", { contenteditable: "true" });
  const inner = el("SPAN", { contenteditable: "false" }, el("P", {}, editor));
  assert.equal(isEditableTarget(inner), true);
  const combobox = el("DIV", { role: "combobox" });
  assert.equal(isEditableTarget(el("SPAN", {}, combobox)), true);
});

test("обычные элементы и пустые цели — не поле", () => {
  assert.equal(isEditableTarget(el("BODY")), false);
  assert.equal(isEditableTarget(el("BUTTON", {}, el("MAIN", {}, el("BODY")))), false);
  assert.equal(isEditableTarget(null), false);
  assert.equal(isEditableTarget(undefined), false);
  assert.equal(isEditableTarget(window_like()), false);
});

function window_like(): unknown {
  // window/document без tagName и getAttribute.
  return { addEventListener() {} };
}

test("открытые слои: окно, подтверждение, меню", () => {
  assert.match(OPEN_LAYER_SELECTOR, /role='dialog'/);
  assert.match(OPEN_LAYER_SELECTOR, /role='alertdialog'/);
  assert.match(OPEN_LAYER_SELECTOR, /role='menu'/);
  assert.equal(anyLayerOpen({ querySelector: () => ({}) }), true);
  assert.equal(anyLayerOpen({ querySelector: () => null }), false);
  assert.equal(anyLayerOpen(null), false);
});
