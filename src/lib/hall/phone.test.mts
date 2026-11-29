import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { phoneKey, firstPhoneKey } from "./phone.ts";

// Общие примеры с SQL-зеркалом (`private.crm_phone_key` / `crm_first_phone_key`,
// supabase/tests/guest-account-scope.sql читает тот же файл).
type PhoneVector = { name: string; fn: "phoneKey" | "firstPhoneKey"; input: string | null; key: string | null };
const vectors = JSON.parse(readFileSync(new URL("./phone.vectors.json", import.meta.url), "utf8")) as PhoneVector[];

test("phone vectors: the file is complete (the SQL test expects the same count)", () => {
  assert.equal(vectors.length, 41);
});

for (const v of vectors) {
  test(`${v.fn}: ${v.name} — ${JSON.stringify(v.input)}`, () => {
    const got = v.fn === "phoneKey" ? phoneKey(v.input) : firstPhoneKey(v.input);
    assert.equal(got, v.key);
  });
}
