import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyActionFailure } from "./failure.ts";

test("старая страница: сервер не знает действие или не отдаёт файл сборки", () => {
  const unrecognized = new Error('Server Action "7f3a" was not found on the server.');
  unrecognized.name = "UnrecognizedActionError";
  assert.equal(classifyActionFailure(unrecognized), "stale");
  assert.equal(classifyActionFailure(new Error("Failed to find Server Action. This request might be from an older or newer deployment.")), "stale");
  assert.equal(classifyActionFailure(Object.assign(new Error("Loading chunk 12 failed."), { name: "ChunkLoadError" })), "stale");
});

test("обрыв: нет сети, прокси вместо приложения, поток ответа закрыт", () => {
  assert.equal(classifyActionFailure(new TypeError("Failed to fetch")), "network");
  assert.equal(classifyActionFailure(new TypeError("Load failed")), "network");
  assert.equal(classifyActionFailure(new TypeError("NetworkError when attempting to fetch resource.")), "network");
  assert.equal(classifyActionFailure(new Error("An unexpected response was received from the server.")), "network");
  assert.equal(classifyActionFailure(new Error("Connection closed.")), "network");
});

test("обычные ошибки — не выкатка", () => {
  assert.equal(classifyActionFailure(new Error("Стол 1 уже занят в это время")), null);
  assert.equal(classifyActionFailure(new Error("permission denied for function")), null);
  assert.equal(classifyActionFailure(null), null);
  assert.equal(classifyActionFailure(undefined), null);
  assert.equal(classifyActionFailure({ message: "Failed to fetch" }), "network");
});
