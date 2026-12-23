/**
 * Local integration: old unfinished reports stay reachable (docs/handbook/schedule).
 * Нужны локальный Supabase и запущенное приложение: TEST_SITE_URL, по умолчанию http://localhost:3001.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { assertLocal, localEnv } from "./local-env.mjs";
const env = localEnv();
const site = process.env.TEST_SITE_URL || "http://localhost:3001";
assertLocal(site);
// До первой записи в базу: без запущенного приложения проверять нечего.
await fetch(`${site}/login`).catch(() => {
  console.error(`Приложение не отвечает на ${site}: запустите его или задайте TEST_SITE_URL`);
  process.exit(2);
});
const admin = createClient(
  env.NEXT_PUBLIC_SUPABASE_URL,
  env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } },
);
let jar = [];
const client = createServerClient(
  env.NEXT_PUBLIC_SUPABASE_URL,
  env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  {
    cookies: {
      getAll: () => jar,
      setAll: (rows) => {
        for (const cookie of rows) {
          jar = jar.filter((c) => c.name !== cookie.name);
          jar.push(cookie);
        }
      },
    },
  },
);
const check = (r) => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};
const definitionId = randomUUID(),
  returnedId = randomUUID(),
  submittedId = randomUUID();
try {
  const { user } = check(
    await client.auth.signInWithPassword({
      email: "owner@test.com",
      password: "password123",
    }),
  );
  const venue = check(await client.rpc("get_active_venue_id"));
  const settings = check(
    await admin
      .from("schedule_task_settings")
      .select("enabled_from")
      .eq("venue_id", venue)
      .maybeSingle(),
  );
  assert(!settings?.enabled_from, "Local task processing must remain off");
  const source = check(
    await admin
      .from("schedule_task_definitions")
      .select("*")
      .eq("venue_id", venue)
      .limit(1)
      .single(),
  );
  const definition = {
    ...source,
    id: definitionId,
    name: "TEST history definition",
    source_key: `test-history:${definitionId}`,
    enabled: false,
  };
  check(await admin.from("schedule_task_definitions").insert(definition));
  const date = (days) =>
    new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const returnedMarker = `TEST old returned report ${returnedId}`;
  const submittedMarker = `TEST old submitted report ${submittedId}`;
  // Свой отчёт на приёмку не показывают — сдавшим записан другой сотрудник заведения.
  const { user_id: colleague } = check(
    await admin
      .from("user_venue_roles")
      .select("user_id")
      .eq("venue_id", venue)
      .neq("user_id", user.id)
      .limit(1)
      .single(),
  );
  check(
    await admin.from("schedule_task_occurrences").insert(
      [
        { id: returnedId, name: returnedMarker, status: "returned", user_id: user.id, business_date: date(45) },
        { id: submittedId, name: submittedMarker, status: "submitted", user_id: colleague, business_date: date(46) },
      ].map(({ name, ...row }) => ({
        ...row,
        venue_id: venue,
        account_id: source.account_id,
        definition_id: definitionId,
        snapshot: { ...definition, name },
        deadline_at: new Date(Date.now() + 86400000).toISOString(),
      })),
    ),
  );
  const cookie = jar.map((c) => `${c.name}=${c.value}`).join("; ");
  const legacy = await fetch(`${site}/schedule?tab=tasks`, {
    headers: { cookie },
    redirect: "manual",
  });
  assert.equal(legacy.status, 307);
  assert.equal(
    new URL(legacy.headers.get("location"), site).pathname,
    "/schedule/tasks",
  );
  const response = await fetch(`${site}/schedule/tasks`, {
    headers: { cookie },
  });
  assert.equal(response.status, 200);
  const tasksPage = await response.text();
  for (const marker of [returnedMarker, submittedMarker])
    assert(tasksPage.includes(marker), "The pending report outside the 31-day window was omitted");
  const calendar = async (day) => {
    const page = await fetch(`${site}/schedule?showTasks=1&date=${day}`, { headers: { cookie } });
    assert.equal(page.status, 200);
    return page.text();
  };
  // Отчёты на приёмке — за все дни, с любой недели; остальные задачи — в своей неделе.
  const current = await calendar(date(0));
  assert(current.includes(submittedMarker), "Calendar omitted the old report awaiting review");
  assert(current.includes("Отчёты на приёмке"), "The review queue button is missing");
  const own = await calendar(date(45));
  assert(own.includes(returnedMarker), "The report's own week omitted the returned report");
  console.log(
    "PASS: legacy redirect; tasks screen keeps 45-day-old unfinished reports; review queue is visible from the current week; a returned report stays in its own week",
  );
} finally {
  check(
    await admin.from("schedule_task_occurrences").delete().in("id", [returnedId, submittedId]),
  );
  check(
    await admin
      .from("schedule_task_definitions")
      .delete()
      .eq("id", definitionId),
  );
  check(
    await admin
      .from("schedule_task_history")
      .delete()
      .in("entity_id", [definitionId, returnedId, submittedId]),
  );
  await client.auth.signOut({ scope: "local" });
}
