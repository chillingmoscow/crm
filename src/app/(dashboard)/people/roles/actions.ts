"use server";

import {
  createClient,
  getCachedActiveAccountId,
  getCachedPermissionChecker,
  getCachedUser,
} from "@/lib/supabase/server";
import { writeAuditEvent } from "@/lib/audit/write";
import { errorText } from "@/lib/actions/error-text";
import { asLooseDb } from "@/lib/supabase/loose";
import {
  deleteBlockerSections,
  roleDeleteRefusal,
  type DeleteBlockerSection,
} from "@/lib/org/delete-blockers";
import { revalidatePath } from "next/cache";
import { actionResult } from "@/lib/actions/result";
import {
  findTemplate,
  templateCodes,
  type TemplateId,
} from "./[roleId]/_components/permission-templates";

export async function createRole(input: {
  name: string;
  /**
   * If provided, copy all `granted=true` permissions from this source role
   * into the freshly-created role. Source must be visible to the active
   * account (system role OR custom role owned by the account).
   * If the copy step fails, the role is still created — we surface a soft
   * warning instead of rolling back, so the user keeps the new role and
   * can adjust permissions manually.
   */
  copyFromRoleId?: string | null;
  /** Шаблон прав для новой должности. Если задан и `copyFromRoleId` — побеждает копирование. */
  templateId?: TemplateId | null;
  /** Optional lucide icon name from ICON_REGISTRY. */
  icon?: string | null;
  /** Optional palette tint name from `@/lib/palette` (gray/blue/…). */
  iconColor?: string | null;
}): Promise<{ id: string | null; error: string | null; warning?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { id: null, error: "Не авторизован" };

  // Stage D venue-scope refactor: account_id больше не существует.
  // Роли создаются в активном venue.
  const { data: venueIdData } = await supabase.rpc("get_active_venue_id");
  const venueId = (venueIdData as string | null) ?? null;
  if (!venueId) return { id: null, error: "Заведение не выбрано" };

  const trimmed = input.name.trim();
  const code = `custom_${trimmed
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_]/g, "")
    .substring(0, 40)}`;

  const insertPayload = {
    venue_id: venueId,
    name: trimmed,
    code,
    icon: input.icon && input.icon.trim() ? input.icon : null,
    icon_color: input.iconColor && input.iconColor.trim() ? input.iconColor : null,
  };
  const { data, error } = await supabase
    .from("roles")
    .insert(insertPayload as never)
    .select("id")
    .single();

  if (error) return { id: null, error: error.message };

  let warning: string | undefined;
  if (input.copyFromRoleId) {
    const { error: copyError } = await supabase.rpc("copy_role_permissions", {
      p_source_role_id: input.copyFromRoleId,
      p_target_role_id: data.id,
    });
    if (copyError) {
      warning = `Должность создана, но не удалось скопировать права: ${copyError.message}`;
    }
  } else if (input.templateId) {
    try {
      await applyRoleTemplateImpl(data.id, input.templateId);
    } catch (e) {
      warning = `Должность создана, но не удалось выставить права по шаблону: ${e instanceof Error ? e.message : "ошибка"}`;
    }
  }

  revalidatePath("/people/roles");
  return { id: data.id, error: null, warning };
}

export async function updateRole(
  roleId: string,
  data: {
    name: string;
    comment: string | null;
    icon?: string | null;
    iconColor?: string | null;
    /** Нужна ли медкнижка сотрудникам должности. */
    requiresMedicalBook?: boolean;
  }
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован" };

  const { data: role } = await supabase
    .from("roles")
    .select("code, venue_id, requires_medical_book")
    .eq("id", roleId)
    .maybeSingle();

  if (role?.code === "owner")
    return { error: "Нельзя редактировать должность Владелец" };

  const trimmed = data.name.trim();
  if (!trimmed) return { error: "Название не может быть пустым" };

  // Whitelist on icon: empty string → null (clear). Other validation
  // happens client-side via ICON_REGISTRY — backend just stores.
  const updatePayload: {
    name: string;
    comment: string | null;
    icon?: string | null;
    icon_color?: string | null;
    requires_medical_book?: boolean;
  } = {
    name: trimmed,
    comment: data.comment,
  };
  if (data.icon !== undefined) {
    updatePayload.icon = data.icon && data.icon.trim() ? data.icon : null;
  }
  if (data.iconColor !== undefined) {
    updatePayload.icon_color =
      data.iconColor && data.iconColor.trim() ? data.iconColor : null;
  }

  const medicalChanged =
    typeof data.requiresMedicalBook === "boolean" &&
    !!role &&
    data.requiresMedicalBook !== role.requires_medical_book;
  if (medicalChanged) {
    updatePayload.requires_medical_book = data.requiresMedicalBook;
  }

  // .select: под RLS запрет даёт не ошибку, а 0 строк — журнал пишем только
  // о настоящем изменении.
  const { data: updated, error } = await supabase
    .from("roles")
    .update(updatePayload as never)
    .eq("id", roleId)
    .select("id");

  if (error) return { error: error.message };
  if (!updated?.length) return { error: "Нет прав на изменение должности" };

  // Требование медкнижки меняет штрафы и напоминания сотрудников — в журнал.
  if (medicalChanged) {
    const accountId = await getCachedActiveAccountId();
    if (accountId) {
      await writeAuditEvent({
        accountId,
        venueId: role?.venue_id ?? null,
        userId: user.id,
        actionCode: "role.medical_book_changed",
        entityType: "role",
        entityId: roleId,
        details: { name: trimmed, required: data.requiresMedicalBook },
      });
    }
  }

  revalidatePath("/people/roles");
  return { error: null };
}

export async function setRoleScheduleVisibility(roleId: string, visible: boolean) {
  const db = await createClient();
  const can = await getCachedPermissionChecker();
  const { data: venueId } = await db.rpc("get_active_venue_id");
  if (!venueId || !can("people.manage_roles") || typeof visible !== "boolean") {
    return { error: "Нет доступа к настройке расписания" };
  }
  const table = asLooseDb(db).from<{ role_id: string }[]>("schedule_hidden_roles");
  const { data: changed, error } = visible
    ? await table.delete().eq("venue_id", venueId).eq("role_id", roleId).select("role_id")
    : await table.upsert({ venue_id: venueId, role_id: roleId }, {
      onConflict: "venue_id,role_id",
      ignoreDuplicates: true,
    }).select("role_id");
  if (error) return { error: error.message };
  // Пишем только настоящее переключение: повторный клик ничего не меняет.
  if (changed && changed.length > 0) {
    const [user, accountId, role] = await Promise.all([
      getCachedUser(),
      getCachedActiveAccountId(),
      db.from("roles").select("name").eq("id", roleId).maybeSingle(),
    ]);
    if (user && accountId) {
      await writeAuditEvent({
        accountId,
        venueId,
        userId: user.id,
        actionCode: "schedule.role.visibility_changed",
        entityType: "role",
        entityId: roleId,
        details: { name: role.data?.name ?? null, visible },
      });
    }
  }
  revalidatePath("/schedule");
  revalidatePath(`/people/roles/${roleId}`);
  return { error: null };
}

/**
 * «Отмечает приход» у должности (миграция 492): выключено — сотрудники по умолчанию «по
 * графику». Версия с сегодняшней рабочей даты, прошлые дни не переписываются. Право и
 * принадлежность должности заведению проверяет база; в журнал — только настоящая смена.
 */
export async function setRoleMarksAttendance(roleId: string, marks: boolean): Promise<{ error: string | null }> {
  try {
    const db = await createClient();
    if (typeof marks !== "boolean") throw new Error("Не указано, отмечает ли должность приход");
    const { data: venueId } = await db.rpc("get_active_venue_id");
    const changed = await asLooseDb(db).rpc("role_set_marks_attendance", { p_role_id: roleId, p_marks: marks });
    if (changed.error) throw new Error(changed.error.message);
    if (changed.data === true) {
      const [user, accountId, role] = await Promise.all([
        getCachedUser(),
        getCachedActiveAccountId(),
        db.from("roles").select("name").eq("id", roleId).maybeSingle(),
      ]);
      if (user && accountId) {
        await writeAuditEvent({
          accountId,
          venueId: venueId ?? null,
          userId: user.id,
          actionCode: "role.checkin_changed",
          entityType: "role",
          entityId: roleId,
          details: { name: role.data?.name ?? null, marks },
        });
      }
    }
    revalidatePath(`/people/roles/${roleId}`);
    revalidatePath("/people/payroll");
    return { error: null };
  } catch (e) {
    return { error: errorText(e, "Не удалось сохранить настройку отметки прихода") };
  }
}

// ────────────────────────────────────────────────────────────────────────
//  Archive / Restore / Hard-delete — docs/CONVENTIONS.md §2
//  roles — venue-scoped (system venue_id IS NULL — НЕ архивируемы).
// ────────────────────────────────────────────────────────────────────────

export type RoleArchiveImpact = {
  /** Сотрудники с этой ролью (CASCADE — членства удалятся при hard-delete). */
  members: number;
  /** Приглашения на эту роль (CASCADE). */
  invitations: number;
};

async function assertRoleOwner(
  supabase: Awaited<ReturnType<typeof createClient>>,
  roleId: string,
  userId: string,
): Promise<{ ok: true; name: string; venue_id: string; code: string } | { ok: false; error: string }> {
  const { data: role } = await supabase
    .from("roles")
    .select("id, name, venue_id, code")
    .eq("id", roleId)
    .maybeSingle();
  if (!role) return { ok: false, error: "Должность не найдена" };
  if (role.venue_id === null) {
    return { ok: false, error: "Системную должность нельзя архивировать или удалить" };
  }
  if (role.code === "owner") {
    return { ok: false, error: "Должность Владелец нельзя удалить" };
  }

  const { data: venue } = await supabase
    .from("venues")
    .select("account_id")
    .eq("id", role.venue_id)
    .maybeSingle();
  if (!venue) return { ok: false, error: "Заведение не найдено" };

  const { data: account } = await supabase
    .from("accounts")
    .select("owner_id")
    .eq("id", venue.account_id)
    .maybeSingle();
  if (!account || account.owner_id !== userId) {
    return { ok: false, error: "Действие доступно только владельцу аккаунта" };
  }
  return { ok: true, name: role.name, venue_id: role.venue_id, code: role.code };
}

export async function getRoleArchiveImpact(
  roleId: string,
): Promise<RoleArchiveImpact> {
  const supabase = await createClient();
  const headOpts = { count: "exact" as const, head: true };
  const [members, invitations] = await Promise.all([
    supabase.from("user_venue_roles").select("user_id", headOpts).eq("role_id", roleId),
    supabase.from("invitations").select("id", headOpts).eq("role_id", roleId),
  ]);
  return {
    members: members.count ?? 0,
    invitations: invitations.count ?? 0,
  };
}

export async function archiveRole(
  roleId: string,
  opts: { confirmName: string },
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован" };

  const ownerCheck = await assertRoleOwner(supabase, roleId, user.id);
  if (!ownerCheck.ok) return { error: ownerCheck.error };

  if (opts.confirmName.trim() !== ownerCheck.name.trim()) {
    return { error: "Введите название точно как у должности" };
  }

  const db = supabase as unknown as {
    from: (t: string) => {
      update: (v: unknown) => { eq: (col: string, val: string) => Promise<{ error: { message: string } | null }> };
    };
  };
  const { error } = await db
    .from("roles")
    .update({ archived_at: new Date().toISOString(), archived_by: user.id })
    .eq("id", roleId);
  if (error) return { error: error.message };

  revalidatePath("/people/roles");
  revalidatePath("/people/roles/archive");
  return { error: null };
}

export async function restoreRole(
  roleId: string,
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован" };

  const ownerCheck = await assertRoleOwner(supabase, roleId, user.id);
  if (!ownerCheck.ok) return { error: ownerCheck.error };

  const db = supabase as unknown as {
    from: (t: string) => {
      update: (v: unknown) => { eq: (col: string, val: string) => Promise<{ error: { message: string } | null }> };
    };
  };
  const { error } = await db
    .from("roles")
    .update({ archived_at: null, archived_by: null })
    .eq("id", roleId);
  if (error) return { error: error.message };

  revalidatePath("/people/roles");
  revalidatePath("/people/roles/archive");
  return { error: null };
}

/**
 * История, из-за которой должность нельзя удалить навсегда (зарплата,
 * кандидаты, квалификации графика…), по разделам — RPC role_delete_blockers
 * (миграция 435), только владельцу аккаунта. Статья ФОТ должности сюда
 * входит, только если она выбрана в настройках зарплаты: иначе при удалении
 * она удаляется или уходит в архив сама.
 */
export async function getRoleDeleteBlockers(roleId: string): Promise<DeleteBlockerSection[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];
  return loadRoleDeleteBlockers(supabase, roleId);
}

async function loadRoleDeleteBlockers(
  supabase: Awaited<ReturnType<typeof createClient>>,
  roleId: string,
): Promise<DeleteBlockerSection[]> {
  const { data, error } = await supabase.rpc("role_delete_blockers", { p_role_id: roleId });
  if (error) {
    console.error("[role_delete_blockers]", error);
    return [];
  }
  return deleteBlockerSections(data ?? []);
}

export async function deleteRole(
  roleId: string,
  opts?: { confirmName?: string }
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован" };

  const ownerCheck = await assertRoleOwner(supabase, roleId, user.id);
  if (!ownerCheck.ok) return { error: ownerCheck.error };

  if (opts?.confirmName !== undefined && opts.confirmName.trim() !== ownerCheck.name.trim()) {
    return { error: "Введите название точно как у должности" };
  }

  // RLS roles_delete_manage отбьёт если venue не в активном аккаунте —
  // молча, 0 строк, поэтому проверяем, что строка правда удалилась.
  // CASCADE: user_venue_roles + invitations + role_permissions (миграция 197).
  // Статья ФОТ без операций удаляется, с операциями уходит в архив (435).
  const { data: deleted, error } = await supabase
    .from("roles")
    .delete()
    .eq("id", roleId)
    .select("id");
  if (error) {
    // 23503 — на должность ссылается история без каскада (зарплата,
    // кандидаты, допуски графика…). Отказ триггера про статью ФОТ
    // в настройках зарплаты — по-русски, его пропускает errorText.
    if (roleDeleteRefusal(error, []) !== null) {
      const sections = await loadRoleDeleteBlockers(supabase, roleId);
      return { error: roleDeleteRefusal(error, sections) };
    }
    return { error: errorText(error, "Не удалось удалить должность") };
  }
  if (!deleted || deleted.length === 0) {
    return { error: "Должность не удалена: нет прав на удаление в этом заведении" };
  }

  revalidatePath("/people/roles");
  return { error: null };
}

export async function setRolePermission(
  roleId: string,
  permissionId: string,
  granted: boolean
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован" };

  // Prevent editing the owner role; all other roles (including system ones) are editable
  const { data: role } = await supabase
    .from("roles")
    .select("code")
    .eq("id", roleId)
    .maybeSingle();

  if (role?.code === "owner")
    return { error: "Нельзя редактировать должность Владелец" };

  const { error } = await supabase.rpc("set_effective_role_permission", {
    p_role_id: roleId,
    p_permission_id: permissionId,
    p_granted: granted,
  });

  if (error) return { error: error.message };

  revalidatePath("/people/roles");
  return { error: null };
}

/**
 * Выставить несколько прав должности за один вызов — выбор уровня раздела
 * на вкладке «Права доступа». Server actions с клиента идут по очереди,
 * поэтому 20 отдельных `setRolePermission` при смене уровня — 20 круговых
 * запросов подряд. Здесь доступ проверяется один раз до записи, а RPC идут
 * пачками по 10. `failed` — id прав, которые записать не удалось (клиент
 * откатывает только их; удавшиеся остаются — так экран совпадает с БД).
 */
const MAX_PERMISSION_CHANGES = 200;
const PERMISSION_WRITE_BATCH = 10;

export async function setRolePermissions(
  roleId: string,
  changes: { permissionId: string; granted: boolean }[],
): Promise<{ error: string | null; failed: string[] }> {
  // Последнее изменение по праву выигрывает — дубли не пишем дважды.
  const unique = [...new Map(changes.map((c) => [c.permissionId, c])).values()].filter(
    (c) => typeof c.permissionId === "string" && typeof c.granted === "boolean",
  );
  const allIds = unique.map((c) => c.permissionId);
  if (unique.length === 0) return { error: null, failed: [] };
  if (unique.length > MAX_PERMISSION_CHANGES)
    return { error: "Слишком много изменений за раз", failed: allIds };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован", failed: allIds };

  const can = await getCachedPermissionChecker();
  if (!can("people.manage_roles"))
    return { error: "Нет права менять права должностей", failed: allIds };

  const { data: role } = await supabase
    .from("roles")
    .select("code")
    .eq("id", roleId)
    .maybeSingle();
  if (!role) return { error: "Должность не найдена", failed: allIds };
  if (role.code === "owner")
    return { error: "Нельзя редактировать должность Владелец", failed: allIds };

  const result = await writeRolePermissions(supabase, roleId, unique);
  revalidatePath("/people/roles");
  return result;
}

/** Запись прав пачками по PERMISSION_WRITE_BATCH. Доступ проверяет вызывающий. */
async function writeRolePermissions(
  supabase: Awaited<ReturnType<typeof createClient>>,
  roleId: string,
  changes: { permissionId: string; granted: boolean }[],
): Promise<{ error: string | null; failed: string[] }> {
  const failed: string[] = [];
  let firstError: string | null = null;
  for (let i = 0; i < changes.length; i += PERMISSION_WRITE_BATCH) {
    const batch = changes.slice(i, i + PERMISSION_WRITE_BATCH);
    const results = await Promise.all(
      batch.map(async (c) => {
        const { error } = await supabase.rpc("set_effective_role_permission", {
          p_role_id: roleId,
          p_permission_id: c.permissionId,
          p_granted: c.granted,
        });
        return { id: c.permissionId, error };
      }),
    );
    for (const r of results) {
      if (!r.error) continue;
      failed.push(r.id);
      firstError ??= r.error.message;
    }
  }
  return { error: firstError, failed };
}

/**
 * Выставить должности РОВНО права шаблона (остальные снять) и запомнить
 * шаблон. Права, которых нет в БД, шаблон пропускает. Одна запись в журнале
 * на весь шаблон — отдельные права пишет триггер role_permissions.
 */
async function applyRoleTemplateImpl(roleId: string, templateId: TemplateId | null): Promise<void> {
  const supabase = await createClient();
  const user = await getCachedUser();
  if (!user) throw new Error("Не авторизован");
  const can = await getCachedPermissionChecker();
  if (!can("people.manage_roles")) throw new Error("Нет права менять права должностей");
  const template = templateId ? findTemplate(templateId) : null;
  if (templateId && !template) throw new Error("Шаблон не найден");

  const { data: role } = await supabase
    .from("roles")
    .select("id, code, name, venue_id")
    .eq("id", roleId)
    .maybeSingle();
  if (!role) throw new Error("Должность не найдена");
  if (role.code === "owner") throw new Error("Нельзя редактировать должность Владелец");

  if (template) {
    const [{ data: permissions, error: permError }, { data: current, error: curError }] = await Promise.all([
      supabase.from("permissions").select("id, code"),
      supabase.rpc("get_effective_role_permissions", { p_role_ids: [roleId] }),
    ]);
    if (permError || curError || !permissions) throw new Error("Не удалось загрузить права");
    const granted = new Set((current ?? []).filter((r) => r.granted).map((r) => r.permission_id));
    const target = templateCodes(template.id, new Set(permissions.map((p) => p.code)));
    const changes = permissions
      .filter((p) => target.has(p.code) !== granted.has(p.id))
      .map((p) => ({ permissionId: p.id, granted: target.has(p.code) }));
    const result = await writeRolePermissions(supabase, roleId, changes);
    if (result.failed.length > 0)
      throw new Error(`Не удалось применить шаблон: ${result.failed.length} из ${changes.length} прав не записались`);
  }

  const { data: updated, error } = await asLooseDb(supabase)
    .from("roles")
    .update({ permission_template: template?.id ?? null })
    .eq("id", roleId)
    .select("id");
  if (error || !updated || (updated as unknown[]).length === 0)
    throw new Error("Не удалось сохранить шаблон должности");

  const accountId = await getCachedActiveAccountId();
  if (template && accountId) {
    await writeAuditEvent({
      accountId,
      venueId: role.venue_id ?? null,
      userId: user.id,
      actionCode: "role.template_applied",
      entityType: "role",
      entityId: roleId,
      details: { name: role.name, template: template.label },
    });
  }
  revalidatePath("/people/roles");
  revalidatePath(`/people/roles/${roleId}`);
}

/** Применить шаблон прав (`null` — снять отметку шаблона, права не трогать). */
export async function applyRoleTemplate(roleId: string, templateId: TemplateId | null) {
  return actionResult(() => applyRoleTemplateImpl(roleId, templateId), "Не удалось применить шаблон");
}

/**
 * Текущие права должности из БД. Вкладка перечитывает их, если запись
 * оборвалась (сеть): неизвестно, какие права успели записаться, поэтому
 * экран берёт состояние из базы, а не угадывает откатом.
 */
export async function getRolePermissionStates(
  roleId: string,
): Promise<{ data: { role_id: string; permission_id: string; granted: boolean }[] | null; error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { data: null, error: "Не авторизован" };
  // Вызывается только из редактора прав — тот же доступ, что и на запись.
  const can = await getCachedPermissionChecker();
  if (!can("people.manage_roles"))
    return { data: null, error: "Нет доступа к правам должностей" };

  const { data, error } = await supabase.rpc("get_effective_role_permissions", {
    p_role_ids: [roleId],
  });
  if (error) return { data: null, error: error.message };
  return {
    data: (data ?? []).map((r) => ({
      role_id: r.role_id,
      permission_id: r.permission_id,
      granted: r.granted,
    })),
    error: null,
  };
}
