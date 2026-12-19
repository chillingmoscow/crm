import { test } from "node:test";
import assert from "node:assert/strict";
import { detectActPhoto } from "./image-type.ts";

const bytes = (...v: Array<number | string>) =>
  Uint8Array.from(v.flatMap((x) => (typeof x === "string" ? [...x].map((c) => c.charCodeAt(0)) : [x])));

test("форматы фото по первым байтам", () => {
  assert.equal(detectActPhoto(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0))?.ext, "jpg");
  assert.equal(detectActPhoto(bytes(0x89, "PNG", 0, 0, 0, 0, 0, 0, 0, 0))?.ext, "png");
  assert.equal(detectActPhoto(bytes("RIFF", 0, 0, 0, 0, "WEBP"))?.ext, "webp");
  assert.equal(detectActPhoto(bytes(0, 0, 0, 24, "ftypheic"))?.mime, "image/heic");
  assert.equal(detectActPhoto(bytes(0, 0, 0, 24, "ftypmp42")), null);
  assert.equal(detectActPhoto(bytes("%PDF-1.4", 0, 0, 0, 0)), null);
  assert.equal(detectActPhoto(new Uint8Array(0)), null);
});
