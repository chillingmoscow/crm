import { test } from "node:test";
import assert from "node:assert/strict";

import { applyDraftChanges, draftChanges } from "./draft-patch.ts";

test("черновик — только изменённые поля", () => {
  const base = { name: "Анна", phone: "+7900", tags: ["vip"] };
  assert.deepEqual(draftChanges(base, { name: "Анна", phone: "+7911", tags: ["vip"] }), { phone: "+7911" });
  assert.deepEqual(draftChanges(base, { ...base }), {});
  assert.deepEqual(draftChanges(null, { name: "Новый" }), { name: "Новый" }, "новая карточка — всё введённое");
  assert.deepEqual(draftChanges({ note: null } as { note?: string | null }, { note: undefined }), {}, "пусто и null — одно и то же");
});

test("после выкатки правки ложатся на свежую карточку, чужие изменения не откатываются", () => {
  const atOpen = { name: "Анна", phone: "+7900", email: "a@x.ru" };
  const mine = draftChanges(atOpen, { ...atOpen, phone: "+7911" });
  // Пока шла выкатка, коллега поменял почту.
  const fresh = { name: "Анна", phone: "+7900", email: "new@x.ru" };
  assert.deepEqual(applyDraftChanges(fresh, mine), { name: "Анна", phone: "+7911", email: "new@x.ru" });
});
