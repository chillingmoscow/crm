import { test } from "node:test";
import assert from "node:assert/strict";

import { unloadGuardActive } from "./unload-guard.ts";

test("защита от ухода видна пробным событием и снимается вместе с обработчиком", () => {
  const page = new EventTarget();
  assert.equal(unloadGuardActive(page), false);
  let dirty = true;
  const guard = (e: Event) => {
    if (dirty) e.preventDefault();
  };
  page.addEventListener("beforeunload", guard);
  assert.equal(unloadGuardActive(page), true, "несохранённое — перезагрузку не начинаем");
  dirty = false;
  assert.equal(unloadGuardActive(page), false, "обработчик есть, но сохранено — можно");
  // Как в редакторах: `returnValue = ""` вместе с preventDefault.
  page.removeEventListener("beforeunload", guard);
  page.addEventListener("beforeunload", (e) => {
    e.preventDefault();
    (e as Event & { returnValue: unknown }).returnValue = "";
  });
  assert.equal(unloadGuardActive(page), true);
  assert.equal(unloadGuardActive(undefined), false);
});
