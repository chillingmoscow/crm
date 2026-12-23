import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LEVEL_LABELS,
  PERMISSION_GROUPS,
  PERMISSION_SUBSECTIONS,
  codeOrder,
  detectLevel,
  fallbackSubsection,
  subsectionCodes,
} from "./permission-modules.ts";
import { NAV_SECTIONS } from "../../../../../../components/shared/nav-sections.ts";

/**
 * Снимок справочника прав из локальной БД. Обновлять, когда миграция
 * добавляет, переносит или удаляет право:
 *
 *   docker exec supabase_db_crm psql -U postgres -At -c "select '  \"'||module||'\": ['||string_agg('\"'||code||'\"', ', ' order by code)||'],' from permissions group by module order by module"
 *
 * Новое право нужно ещё и положить в уровень подраздела (permission-modules.ts),
 * иначе тест ниже упадёт: подраздел с таким правом показывался бы «Своим
 * набором», а выбор «Полного доступа» молча снимал бы новое право.
 */
const DB_PERMISSIONS: Record<string, string[]> = {
  "crm": ["crm.adjust_loyalty_balance", "crm.cancel_reservation", "crm.delete_reservations", "crm.manage_guests", "crm.manage_loyalty", "crm.manage_reservations", "crm.view_guest_details", "crm.view_guests", "crm.view_loyalty", "crm.view_reservations"],
  "finance": ["finance.create_transaction", "finance.delete_attachments", "finance.delete_bank_account", "finance.delete_category", "finance.delete_counterparty", "finance.delete_transaction", "finance.export", "finance.manage_bank_accounts", "finance.manage_categories", "finance.manage_counterparties", "finance.manage_posting_rules", "finance.update_any_transaction", "finance.update_transaction", "finance.upload_attachments", "finance.view_all_legal_entities", "finance.view_all_venues", "finance.view_attachments", "finance.view_bank_accounts", "finance.view_categories", "finance.view_counterparties", "finance.view_dashboard", "finance.view_transactions"],
  "inventory_documents": ["inventory.adjust_results", "inventory.assign_writeoff_pool", "inventory.comment_results", "inventory.fill_assigned_documents", "inventory.finalize_results", "inventory.manage_documents", "inventory.post_deductions", "inventory.recount_documents", "inventory.use_ai_suggestions", "inventory.view_documents", "inventory.view_results", "stock.create_acts", "stock.create_cooking", "stock.create_processing", "stock.create_supplies", "stock.post_acts", "stock.post_cooking", "stock.post_processing", "stock.post_supplies"],
  "inventory_integration": ["inventory.sync_quickresto"],
  "inventory_products": ["inventory.manage_products", "inventory.view_products"],
  "inventory_scope": ["inventory.view_all_venues"],
  "inventory_stores": ["inventory.manage_stores", "inventory.view_stores"],
  "kb": ["kb.ask_ai", "kb.comment_pages", "kb.create_pages", "kb.delete_pages", "kb.edit_any_page", "kb.edit_own_pages", "kb.export_pages", "kb.import_pages", "kb.lock_pages", "kb.manage_attachments", "kb.manage_required_reading", "kb.manage_templates", "kb.use_ai", "kb.view_analytics", "kb.view_pages", "kb.view_version_history"],
  "org": ["org.delete_legal_entity", "org.delete_venue", "org.manage_account", "org.manage_legal_entities", "org.manage_venues", "org.view_account", "org.view_audit", "org.view_legal_entities", "org.view_venues"],
  "payroll": ["payroll.approve", "payroll.configure", "payroll.pay", "payroll.review", "payroll.sync", "payroll.view", "payroll.view_own"],
  "people": ["people.delete_department", "people.delete_role", "people.delete_staff", "people.edit_staff", "people.invite_staff", "people.manage_candidates", "people.manage_roles", "people.terminate_staff", "people.view_roles", "people.view_staff", "people.view_staff_details"],
  "sales": ["sales.adjust_shifts", "sales.configure_shifts", "sales.export_shifts", "sales.plan", "sales.sync_shifts", "sales.view_own_upsells", "sales.view_shifts"],
  "schedule_checklists": ["schedule.checklist_archive", "schedule.checklist_create", "schedule.checklist_edit", "schedule.checklist_publish", "schedule.review"],
  "schedule_shifts": ["schedule.qualifications", "schedule.shift_assign", "schedule.shift_copy", "schedule.shift_create", "schedule.shift_delete", "schedule.shift_edit", "schedule.shift_publish", "schedule.view_all"],
  "schedule_templates": ["schedule.template_archive", "schedule.template_copy", "schedule.template_create", "schedule.template_edit"],
  "settings": ["settings.manage_billing", "settings.manage_integrations", "settings.manage_notifications", "settings.use_dadata"],
  "workstation": ["payroll.hand_out", "workstation.access"],
};
const ALL_CODES = Object.values(DB_PERMISSIONS).flat();

const sub = (id: string) => {
  const s = PERMISSION_SUBSECTIONS.find((x) => x.id === id);
  assert.ok(s, `нет подраздела ${id}`);
  return s;
};

test("каждый код БД — ровно в одном подразделе", () => {
  const seen = new Map<string, string>();
  for (const s of PERMISSION_SUBSECTIONS) {
    for (const code of subsectionCodes(s)) {
      assert.ok(!seen.has(code), `${code} сразу в «${seen.get(code)}» и «${s.label}»`);
      seen.set(code, s.label);
    }
  }
  for (const code of ALL_CODES) assert.ok(seen.has(code), `${code} не разложен ни в один подраздел`);
  for (const code of seen.keys()) assert.ok(ALL_CODES.includes(code), `${code} нет в справочнике`);
});

test("право, открывающее пункт меню, разложено по уровням", () => {
  // Снимок выше обновляют руками; меню ловит новое право, даже если снимок забыли.
  const laidOut = new Set(PERMISSION_SUBSECTIONS.flatMap((s) => [...subsectionCodes(s)]));
  const inMenu = NAV_SECTIONS.flatMap((s) => [s, ...(s.items ?? [])]).flatMap((x) => [
    ...(x.permission ? [x.permission] : []),
    ...(x.permissions ?? []),
  ]);
  assert.ok(inMenu.includes("stock.create_acts"));
  for (const code of inMenu) assert.ok(laidOut.has(code), `${code} открывает пункт меню, но не разложен`);
});

test("id групп и подразделов уникальны, уровни внутри подраздела тоже", () => {
  const ids = PERMISSION_SUBSECTIONS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  const groupIds = PERMISSION_GROUPS.map((g) => g.id);
  assert.equal(new Set(groupIds).size, groupIds.length);
  for (const s of PERMISSION_SUBSECTIONS) {
    const levelIds = s.levels.map((l) => l.id);
    assert.equal(new Set(levelIds).size, levelIds.length, s.label);
    assert.ok(s.levels.length > 0 || s.note, `${s.label}: ни уровней, ни подсказки`);
  }
});

test("уровни идут по шкале Своё → Просмотр → Работа → Полный", () => {
  const scale = ["own", "view", "work", "full"];
  for (const s of PERMISSION_SUBSECTIONS) {
    const idx = s.levels.map((l) => scale.indexOf(l.id));
    assert.ok(idx.every((i, n) => i >= 0 && (n === 0 || i > idx[n - 1])), `${s.label}: ${s.levels.map((l) => l.id)}`);
    for (const l of s.levels) assert.equal(l.label, LEVEL_LABELS[l.id], `${s.label} / ${l.id}`);
  }
});

test("уровни кумулятивны, последний — все коды подраздела", () => {
  for (const s of PERMISSION_SUBSECTIONS) {
    for (let i = 1; i < s.levels.length; i++) {
      const next = new Set(s.levels[i].codes);
      for (const code of s.levels[i - 1].codes) assert.ok(next.has(code), `${s.label}: ${code} пропал в «${s.levels[i].label}»`);
      assert.ok(next.size > s.levels[i - 1].codes.length, `${s.label}: «${s.levels[i].label}» ничего не добавляет`);
    }
    if (s.levels.length) {
      const top = s.levels[s.levels.length - 1].codes;
      assert.deepEqual([...top].sort(), [...subsectionCodes(s)].sort(), s.label);
    }
  }
});

test("порядок групп — как в меню, «Рабочая станция» последней", () => {
  const nav = NAV_SECTIONS.map((s) => s.label);
  const groups = PERMISSION_GROUPS.map((g) => g.label);
  assert.equal(groups[groups.length - 1], "Рабочая станция");
  assert.deepEqual(groups.slice(0, -1), nav);
});

test("«Своё» без кодов — только у floor-подразделов, и у них первым", () => {
  for (const s of PERMISSION_SUBSECTIONS) {
    const empty = s.levels.filter((l) => l.codes.length === 0);
    if (s.floor) {
      assert.equal(s.levels[0].id, "own", s.label);
      assert.equal(s.levels[0].codes.length, 0, s.label);
      assert.equal(empty.length, 1, s.label);
    } else {
      assert.equal(empty.length, 0, `${s.label}: пустой уровень без floor`);
    }
  }
  assert.ok(sub("schedule_shifts").floor);
  assert.ok(sub("schedule_tasks").floor);
});

test("переключатель — ровно один уровень", () => {
  for (const s of PERMISSION_SUBSECTIONS.filter((x) => x.toggle)) assert.equal(s.levels.length, 1, s.label);
  const ws = sub("workstation_access");
  assert.ok(ws.toggle);
  assert.deepEqual([...ws.levels[0].codes], ["workstation.access", "payroll.hand_out"]);
});

test("рабочая станция: один подраздел-переключатель «Доступ», выдаётся и снимается", () => {
  const group = PERMISSION_GROUPS.find((g) => g.id === "workstation");
  assert.ok(group);
  assert.deepEqual(group.subsections.map((s) => s.id), ["workstation_access"]);
  const ws = sub("workstation_access");
  assert.equal(detectLevel(ws, new Set(["workstation.access", "payroll.hand_out"])), "full");
  assert.equal(detectLevel(ws, new Set()), "none");
  for (const s of PERMISSION_SUBSECTIONS) {
    if (s.id === "workstation_access") continue;
    assert.ok(!subsectionCodes(s).has("workstation.access"), s.label);
    assert.ok(!subsectionCodes(s).has("payroll.hand_out"), s.label);
  }
});

test("раскладка по спецификации: своё у зарплаты, допродаж, актов", () => {
  assert.deepEqual([...sub("payroll").levels[0].codes], ["payroll.view_own"]);
  assert.equal(sub("payroll").levels[0].id, "own");
  assert.deepEqual(sub("upsells").levels.map((l) => l.id), ["own"]);
  assert.deepEqual([...sub("upsells").levels[0].codes], ["sales.view_own_upsells"]);
  assert.ok(sub("upsells").note);
  const acts = sub("inventory_acts");
  assert.deepEqual(acts.levels.map((l) => l.id), ["own", "work", "full"]);
  assert.deepEqual([...acts.levels[0].codes].sort(), ["inventory.comment_results", "inventory.fill_assigned_documents", "inventory.view_results"]);
  assert.ok(sub("supplies").note);
  assert.deepEqual(sub("supplies").levels.map((l) => [l.id, [...l.codes]]), [
    ["own", ["stock.create_supplies"]],
    ["full", ["stock.create_supplies", "stock.post_supplies"]],
  ]);
  const writeoffs = sub("writeoffs");
  assert.ok(writeoffs.note);
  assert.deepEqual(writeoffs.levels.map((l) => [l.id, [...l.codes]]), [
    ["own", ["stock.create_acts"]],
    ["full", ["stock.create_acts", "stock.post_acts"]],
  ]);
  assert.deepEqual(sub("cooking").levels.map((l) => [l.id, [...l.codes]]), [
    ["own", ["stock.create_cooking"]],
    ["full", ["stock.create_cooking", "stock.post_cooking"]],
  ]);
  assert.deepEqual(sub("processing").levels.map((l) => [l.id, [...l.codes]]), [
    ["own", ["stock.create_processing"]],
    ["full", ["stock.create_processing", "stock.post_processing"]],
  ]);
});

test("опасные права — только на верхнем уровне, должности — отдельно от сотрудников", () => {
  const dangerous = ["people.manage_roles", "people.delete_staff", "org.delete_legal_entity", "finance.delete_bank_account", "settings.manage_billing"];
  for (const s of PERMISSION_SUBSECTIONS) {
    for (const level of s.levels.slice(0, -1)) {
      for (const code of dangerous) assert.ok(!level.codes.includes(code), `${code} в «${s.label} / ${level.label}»`);
    }
  }
  assert.ok(subsectionCodes(sub("roles")).has("people.manage_roles"));
  assert.ok(!subsectionCodes(sub("staff")).has("people.manage_roles"));
});

test("detectLevel: пусто, точное совпадение, свой набор", () => {
  for (const s of PERMISSION_SUBSECTIONS.filter((x) => x.levels.length)) {
    for (const level of s.levels) assert.equal(detectLevel(s, new Set(level.codes)), level.id, `${s.label} / ${level.label}`);
    assert.equal(detectLevel(s, new Set()), s.floor ? "own" : "none", s.label);
    const top = s.levels[s.levels.length - 1].codes;
    if (top.length > 1 && s.levels.length > 0) {
      const partial = new Set(top);
      partial.delete(top[top.length - 1]);
      const matches = s.levels.some((l) => l.codes.length === partial.size && l.codes.every((c) => partial.has(c)));
      if (!matches) assert.equal(detectLevel(s, partial), "custom", s.label);
    }
  }
});

test("detectLevel узнаёт уровень, если части прав ещё нет в БД", () => {
  const acts = sub("inventory_acts");
  const full = acts.levels[acts.levels.length - 1];
  const available = new Set(full.codes.filter((c) => c !== "inventory.post_deductions"));
  assert.equal(detectLevel(acts, available, available), "full");
  assert.equal(detectLevel(acts, available), "custom");
});

test("новое право из миграции без раскладки — в «Другом», уровень его не теряет", () => {
  for (const s of PERMISSION_SUBSECTIONS) assert.ok(!subsectionCodes(s).has("x.new"));
  const other = fallbackSubsection("x", ["x.new", "x.other"]);
  assert.equal(other.id, "module:x");
  assert.deepEqual(other.levels.map((l) => l.id), ["full"]);
  assert.deepEqual([...other.levels[0].codes], ["x.new", "x.other"]);
});

test("порядок прав в панели идёт от младшего уровня", () => {
  const guests = sub("guests");
  const order = codeOrder(guests);
  assert.ok(order.get("crm.view_guests")! < order.get("crm.adjust_loyalty_balance")!);
  assert.equal(order.size, subsectionCodes(guests).size);
});

test("удаление резервов — верхний уровень подраздела «Резервы»", () => {
  const r = sub("reservations");
  assert.deepEqual(r.levels.map((l) => l.id), ["view", "work", "full"]);
  assert.ok(r.levels[2].codes.includes("crm.delete_reservations"));
  assert.ok(!r.levels[1].codes.includes("crm.delete_reservations"));
});
