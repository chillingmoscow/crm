import assert from "node:assert/strict";
import test from "node:test";
import type { LooseDb } from "../supabase/loose.ts";
import { blockKey } from "./blocks.ts";
import { isIgnored, loadIgnores, setIgnored, WHOLE_PERSON } from "./ignores.ts";

type Row = Record<string, unknown>;

/** Таблица в памяти: ключ — организация, человек, чат. */
function fakeDb(rows: Row[], error: { message: string } | null = null) {
  const from = () => {
    const filters: ((r: Row) => boolean)[] = [];
    let range: [number, number] | null = null;
    let run = () => {
      const found = rows.filter((r) => filters.every((keep) => keep(r)));
      return range ? found.slice(range[0], range[1] + 1) : found;
    };
    const q = {
      select: () => q,
      order: () => q,
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
      range: (a: number, b: number) => ((range = [a, b]), q),
      upsert: (v: Row) => {
        run = () => {
          if (rows.some((r) => ["account_id", "person_id", "chat_id"].every((c) => r[c] === v[c]))) return [];
          rows.push(v);
          return [v];
        };
        return q;
      },
      delete: () => {
        run = () => {
          const gone = rows.filter((r) => filters.every((keep) => keep(r)));
          for (const r of gone) rows.splice(rows.indexOf(r), 1);
          return gone;
        };
        return q;
      },
      then: (done: (v: unknown) => unknown) => Promise.resolve(error ? { data: null, error } : { data: run(), error: null }).then(done),
    };
    return q;
  };
  return { from } as unknown as LooseDb;
}
const row = (account_id: string, person_id: string, chat_id: string) => ({ account_id, person_id, chat_id });
const bar = { accountId: "org", personId: "p1", chatId: "bar", by: "boss" };

test("скрыть и вернуть: повтор ничего не меняет и отвечает false", async () => {
  const rows: Row[] = [row("other", "p1", "bar")];
  const db = fakeDb(rows);
  assert.deepEqual([await setIgnored(db, bar, true), await setIgnored(db, bar, true)], [true, false]);
  assert.deepEqual(rows[1], { ...row("org", "p1", "bar"), created_by: "boss" });
  assert.deepEqual([await setIgnored(db, bar, false), await setIgnored(db, bar, false)], [true, false]);
  assert.deepEqual(rows, [row("other", "p1", "bar")]);
});

test("вернули человека — скрытые у него чаты остаются скрытыми", async () => {
  const db = fakeDb([row("org", "p1", WHOLE_PERSON), row("org", "p1", "bar")]);
  await setIgnored(db, { ...bar, chatId: WHOLE_PERSON }, false);
  assert.deepEqual([...(await loadIgnores(db, "org"))], [blockKey("p1", "bar")]);
});

test("вернули один чат (его и снимает «Пригласить») — «не следить» и другие чаты остаются", async () => {
  const db = fakeDb([row("org", "p1", WHOLE_PERSON), row("org", "p1", "bar"), row("org", "p1", "hall"), row("org", "p2", "bar")]);
  assert.equal(await setIgnored(db, bar, false), true);
  assert.deepEqual([...(await loadIgnores(db, "org"))], [blockKey("p1", WHOLE_PERSON), blockKey("p1", "hall"), blockKey("p2", "bar")]);
});

test("скрыт чат или человек целиком; читается одна организация, один человек и дальше первой тысячи", async () => {
  const hidden = new Set([blockKey("p1", "bar"), blockKey("p2", WHOLE_PERSON)]);
  assert.deepEqual([isIgnored(hidden, "p1", "bar"), isIgnored(hidden, "p1", "hall"), isIgnored(hidden, "p2", "hall")], [true, false, true]);
  const many = Array.from({ length: 1500 }, (_, i) => row("org", `p${i}`, "bar"));
  const db = fakeDb([...many, row("other", "x", "bar")]);
  assert.equal((await loadIgnores(db, "org")).size, 1500);
  assert.deepEqual([...(await loadIgnores(db, "org", "p7"))], [blockKey("p7", "bar")]);
});

test("ошибка базы не глотается", async () => {
  const db = fakeDb([], { message: "нет связи" });
  await assert.rejects(loadIgnores(db, "org"), /нет связи/);
  await assert.rejects(setIgnored(db, bar, true), /нет связи/);
  await assert.rejects(setIgnored(db, bar, false), /нет связи/);
});
