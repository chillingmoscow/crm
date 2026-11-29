import { test } from "node:test";
import assert from "node:assert/strict";

import { NAV_SECTIONS } from "./nav-sections.ts";

test("иконки разделов и пунктов меню не повторяются", () => {
  const seen = new Map<unknown, string>();
  for (const section of NAV_SECTIONS) {
    for (const [name, icon] of [
      [section.label, section.icon] as const,
      ...section.items.map((item) => [`${section.label} / ${item.title}`, item.icon] as const),
    ]) {
      const prev = seen.get(icon);
      assert.equal(prev, undefined, `«${name}» и «${prev}» с одной иконкой`);
      seen.set(icon, name);
    }
  }
});

test("сразу открывают главную страницу только «Люди», «График работы», «Финансы» и «CRM»", () => {
  const withMain = NAV_SECTIONS.filter((s) => s.main).map((s) => s.label);
  assert.deepEqual(withMain, ["Люди", "График работы", "Финансы", "CRM"]);
  for (const section of NAV_SECTIONS.filter((s) => s.main)) {
    assert.ok(
      section.items.some((item) => item.href === section.main),
      `главная страница «${section.label}» должна быть его пунктом`,
    );
  }
});
