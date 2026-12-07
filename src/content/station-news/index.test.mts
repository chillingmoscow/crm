import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { STATION_RELEASES } from "./index.ts";

const dir = fileURLToPath(new URL(".", import.meta.url));
const media = fileURLToPath(new URL("../../../public/station-news/", import.meta.url));

test("каждый файл обновления есть в списке, id — имя файла", () => {
  const files = readdirSync(dir)
    .filter((f) => /^\d.*\.ts$/.test(f))
    .map((f) => f.slice(0, -3))
    .sort();
  assert.deepEqual(STATION_RELEASES.map((r) => r.id).sort(), files);
});

test("id, дата и содержимое", () => {
  for (const r of STATION_RELEASES) {
    assert.match(r.id, /^\d{4}-\d{2}-\d{2}-[a-z0-9-]{1,60}$/, r.id);
    assert.equal(r.date, r.id.slice(0, 10), r.id);
    assert.equal(new Date(`${r.date}T00:00:00Z`).toISOString().slice(0, 10), r.date, r.id);
    assert.ok((r.slides?.length ?? 0) + (r.minor?.length ?? 0) > 0, `${r.id}: пусто`);
  }
});

test("картинки и анимации на месте и в пределах лимитов", () => {
  for (const r of STATION_RELEASES) {
    for (const m of (r.slides ?? []).flatMap((s) => (s.media ? [s.media] : []))) {
      const files: [string, string, number][] =
        m.type === "image"
          ? [[m.src, ".webp", 200]]
          : [[m.src, ".mp4", 1536], [m.poster, ".webp", 200]];
      for (const [name, ext, kb] of files) {
        const path = `${media}${r.id}/${name}`;
        assert.ok(name.endsWith(ext), `${r.id}/${name}: нужен ${ext}`);
        assert.ok(existsSync(path), `${r.id}/${name}: нет файла`);
        assert.ok(statSync(path).size <= kb * 1024, `${r.id}/${name}: больше ${kb} КБ`);
      }
    }
  }
});
