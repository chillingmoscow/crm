// Integration check against a running LOCAL Supabase. Only comparison jobs/runs are created.
// Нужны включённая зарплата и сохранённые настройки мотивации хотя бы у одного заведения стенда.
// Настройки, сохранённые сегодня до 08:15 по заведению, дадут первую сверку только после 08:15.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { loadTs } from "./load-ts.mjs";
import { localEnv } from "./local-env.mjs";

const env = localEnv();
// Обработчик берёт адрес и ключ из окружения, как в приложении.
process.env.NEXT_PUBLIC_SUPABASE_URL = env.NEXT_PUBLIC_SUPABASE_URL;
process.env.SUPABASE_SERVICE_ROLE_KEY = env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.SUPABASE_INTERNAL_URL;
const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
async function financialHash() {
  const hash = createHash("sha256");
  for (const table of [
    "transactions",
    "payroll_accruals",
    "payroll_adjustments",
    "payroll_payments",
    "payroll_transfers",
  ]) {
    hash.update(table);
    for (let offset = 0; ; offset += 1000) {
      const result = await db
        .from(table)
        .select("*")
        .order("id")
        .range(offset, offset + 999);
      if (result.error) throw new Error(`Cannot read local ${table}`);
      hash.update(JSON.stringify(result.data));
      if (result.data.length < 1000) break;
    }
  }
  return hash.digest("hex");
}
const before = await financialHash();
const worker = await loadTs("src/lib/automations/worker.ts");
const started = new Date().toISOString();
await worker.scheduleAutomationComparisons();
let processed = 0;
for (; processed < 100; processed++) {
  const result = await worker.processAutomationComparison();
  assert.ok(!result.error, "Comparison worker returned an error");
  assert.ok(!result.superseded, "Unchanged HTTP snapshot was marked stale");
  if (result.idle) break;
}
assert.ok(processed < 100, "Local comparison queue did not finish");
const runs = await db
  .from("payroll_automation_runs")
  .select("mode,applied_count")
  .gte("created_at", started);
assert.ifError(runs.error);
assert.ok(
  runs.data.every((r) => r.mode === "comparison" && r.applied_count === 0),
);
const done = await db
  .from("payroll_automation_jobs")
  .select("run_id", { count: "exact", head: true })
  .eq("state", "done");
assert.ifError(done.error);
assert.ok(
  done.count > 0,
  "Сверок нет: сохраните на стенде настройки мотивации (payroll_automation_settings)",
);
await worker.scheduleAutomationComparisons();
assert.equal(
  (await worker.processAutomationComparison()).idle,
  true,
  "Unchanged sources scheduled a duplicate",
);
assert.equal(
  await financialHash(),
  before,
  "Comparison changed financial history",
);
console.log(
  `PASS: real local worker, ${processed} jobs, ${runs.data.length} comparison runs, repeat deduplication, unchanged financial history`,
);
