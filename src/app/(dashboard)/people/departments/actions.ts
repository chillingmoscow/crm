"use server";

import { errorText } from "@/lib/actions/error-text";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { countRu } from "@/lib/format/plural";
import { UPSELL_DEPARTMENT_DELETE_BLOCK, isUpsellDepartmentFkError } from "@/lib/people/department-delete";
import { revalidatePath } from "next/cache";

export type DepartmentSummary = {
  id: string;
  name: string;
  icon: string | null;
  icon_color: string | null;
  description: string | null;
  head_role_id: string | null;
  head_role_name: string | null;
  roles_count: number;
  staff_count: number;
};

export type Department = {
  id: string;
  venue_id: string;
  name: string;
  icon: string | null;
  icon_color: string | null;
  description: string | null;
  head_role_id: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
};

export type DepartmentRole = {
  id: string;
  name: string;
  code: string;
  icon: string | null;
  icon_color: string | null;
};

export type DepartmentHead = {
  venue_id: string;
  venue_name: string;
  user_id: string;
  first_name: string | null;
  last_name: string | null;
  avatar_url: string | null;
  role_id: string;
  role_name: string;
};

export async function listDepartments(
  venueId: string | null = null,
): Promise<DepartmentSummary[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_departments_with_counts", {
    p_venue_id: venueId,
  });
  if (error) return [];
  return (data ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    icon: row.icon,
    icon_color: row.icon_color,
    description: row.description,
    head_role_id: row.head_role_id,
    head_role_name: row.head_role_name,
    roles_count: Number(row.roles_count ?? 0),
    staff_count: Number(row.staff_count ?? 0),
  }));
}

export async function getDepartment(
  id: string,
): Promise<{
  department: Department | null;
  roles: DepartmentRole[];
  heads: DepartmentHead[];
}> {
  const supabase = await createClient();

  const [{ data: department }, { data: roles }, { data: heads }] =
    await Promise.all([
      supabase
        .from("departments")
        .select(
          "id, venue_id, name, icon, icon_color, description, head_role_id, created_at, updated_at, created_by, updated_by",
        )
        .eq("id", id)
        .maybeSingle(),
      supabase
        .from("roles")
        .select("id, name, code, icon, icon_color")
        .eq("department_id", id)
        .order("name"),
      supabase.rpc("get_department_heads", { p_department_id: id }),
    ]);

  return {
    department: (department as Department | null) ?? null,
    roles: (roles ?? []) as DepartmentRole[],
    heads: ((heads ?? []) as DepartmentHead[]),
  };
}

export async function createDepartment(input: {
  name: string;
  icon?: string | null;
  iconColor?: string | null;
  description?: string | null;
}): Promise<{ id: string | null; error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { id: null, error: "Не авторизован" };

  // Stage D: venue-scoped только. account_id больше нет.
  const { data: venueIdData } = await supabase.rpc("get_active_venue_id");
  const venueId = (venueIdData as string | null) ?? null;
  if (!venueId) return { id: null, error: "Заведение не выбрано" };

  const name = input.name.trim();
  if (!name) return { id: null, error: "Название не может быть пустым" };

  const { data, error } = await supabase
    .from("departments")
    .insert({
      venue_id: venueId,
      name,
      icon: input.icon?.trim() ? input.icon : null,
      icon_color: input.iconColor?.trim() ? input.iconColor : null,
      description: input.description?.trim() ? input.description : null,
    })
    .select("id")
    .single();

  if (error) return { id: null, error: errorText(error, "Не удалось создать подразделение") };

  revalidatePath("/people/departments");
  return { id: data.id, error: null };
}

export async function updateDepartment(
  id: string,
  patch: {
    name?: string;
    icon?: string | null;
    iconColor?: string | null;
    description?: string | null;
    headRoleId?: string | null;
  },
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован" };

  const update: {
    name?: string;
    icon?: string | null;
    icon_color?: string | null;
    description?: string | null;
    head_role_id?: string | null;
  } = {};
  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed) return { error: "Название не может быть пустым" };
    update.name = trimmed;
  }
  if (patch.icon !== undefined) {
    update.icon = patch.icon?.trim() ? patch.icon : null;
  }
  if (patch.iconColor !== undefined) {
    update.icon_color = patch.iconColor?.trim() ? patch.iconColor : null;
  }
  if (patch.description !== undefined) {
    update.description = patch.description?.trim() ? patch.description : null;
  }
  if (patch.headRoleId !== undefined) {
    update.head_role_id = patch.headRoleId;
  }

  if (Object.keys(update).length === 0) return { error: null };

  const { error } = await supabase
    .from("departments")
    .update(update)
    .eq("id", id);

  if (error) return { error: errorText(error, "Не удалось сохранить подразделение") };

  revalidatePath("/people/departments");
  revalidatePath(`/people/departments/${id}`);
  revalidatePath("/people/roles");
  return { error: null };
}

// ────────────────────────────────────────────────────────────────────────
//  Archive / Restore / Hard-delete — docs/CONVENTIONS.md §2
//  departments — venue-scoped, dependents roles.department_id SET NULL.
// ────────────────────────────────────────────────────────────────────────

export type DepartmentArchiveImpact = {
  /** Роли с этим отделом (SET NULL — отдел отвяжется при hard-delete). */
  roles: number;
};

async function assertDepartmentOwner(
  supabase: Awaited<ReturnType<typeof createClient>>,
  departmentId: string,
  userId: string,
): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  // departments venue_id → venues.account_id → accounts.owner_id
  const { data: dep } = await supabase
    .from("departments")
    .select("id, name, venue_id")
    .eq("id", departmentId)
    .maybeSingle();
  if (!dep) return { ok: false, error: "Отдел не найден" };

  const { data: venue } = await supabase
    .from("venues")
    .select("account_id")
    .eq("id", dep.venue_id)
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
  return { ok: true, name: dep.name };
}

export async function getDepartmentArchiveImpact(
  id: string,
): Promise<DepartmentArchiveImpact> {
  const supabase = await createClient();
  const { count } = await supabase
    .from("roles")
    .select("id", { count: "exact", head: true })
    .eq("department_id", id);
  return { roles: count ?? 0 };
}

export async function archiveDepartment(
  id: string,
  opts: { confirmName: string },
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован" };

  const ownerCheck = await assertDepartmentOwner(supabase, id, user.id);
  if (!ownerCheck.ok) return { error: ownerCheck.error };

  if (opts.confirmName.trim() !== ownerCheck.name.trim()) {
    return { error: "Введите название точно как у отдела" };
  }

  // archived_at — миграция 203, ещё не в Database-типах
  const db = supabase as unknown as {
    from: (t: string) => {
      update: (v: unknown) => { eq: (col: string, val: string) => Promise<{ error: { message: string } | null }> };
    };
  };
  const { error } = await db
    .from("departments")
    .update({ archived_at: new Date().toISOString(), archived_by: user.id })
    .eq("id", id);
  if (error) return { error: errorText(error, "Не удалось перенести подразделение в архив") };

  revalidatePath("/people/departments");
  revalidatePath("/people/departments/archive");
  revalidatePath("/people/roles");
  return { error: null };
}

export async function restoreDepartment(
  id: string,
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован" };

  const ownerCheck = await assertDepartmentOwner(supabase, id, user.id);
  if (!ownerCheck.ok) return { error: ownerCheck.error };

  const db = supabase as unknown as {
    from: (t: string) => {
      update: (v: unknown) => { eq: (col: string, val: string) => Promise<{ error: { message: string } | null }> };
    };
  };
  const { error } = await db
    .from("departments")
    .update({ archived_at: null, archived_by: null })
    .eq("id", id);
  if (error) return { error: errorText(error, "Не удалось восстановить подразделение") };

  revalidatePath("/people/departments");
  revalidatePath("/people/departments/archive");
  return { error: null };
}

/**
 * Сколько актов списания разнесено на подразделение. Удаление стёрло бы решения
 * «кто платит» (с миграции 368 база такое удаление не пропускает). Считается
 * серверным клиентом и только после проверки владельца: пометки видны лишь в
 * активном заведении с правом на списания, а владелец удаляет подразделение
 * любого своего заведения.
 */
async function departmentWriteoffActs(departmentId: string): Promise<number> {
  const { count, error } = await asLooseDb(createAdminClient())
    .from("writeoff_pool_assignments")
    .select("id", { count: "exact", head: true })
    .eq("department_id", departmentId);
  if (error) throw new Error("Не удалось проверить разнесение актов списания");
  return count ?? 0;
}

function writeoffActsBlock(count: number): string {
  return `На подразделение разнесено ${countRu(count, "акт", "акта", "актов")} списания. Перенесите их на другого плательщика в «Документы» → «Акты списаний», затем удалите подразделение.`;
}

/**
 * Участвует ли подразделение в допродажах (миграция 380). Версии правил и
 * посчитанные дни нужны зарплате, поэтому база такое удаление не пропускает.
 * Серверный клиент - по той же причине, что и для
 * актов: владелец удаляет подразделение любого своего заведения.
 */
async function departmentInUpsell(departmentId: string): Promise<boolean> {
  const { count, error } = await createAdminClient()
    .from("sales_upsell_departments")
    .select("department_id", { count: "exact", head: true })
    .eq("department_id", departmentId);
  if (error) throw new Error("Не удалось проверить участие в допродажах");
  return (count ?? 0) > 0;
}

/** Почему подразделение нельзя удалить; `null` - можно. */
async function departmentDeleteBlock(departmentId: string): Promise<string | null> {
  const acts = await departmentWriteoffActs(departmentId);
  if (acts > 0) return writeoffActsBlock(acts);
  if (await departmentInUpsell(departmentId)) return UPSELL_DEPARTMENT_DELETE_BLOCK;
  return null;
}

/** Почему подразделение сейчас нельзя удалить; `null` - можно. Для диалога удаления. */
export async function getDepartmentDeleteRestriction(
  id: string,
): Promise<{ restriction: string | null; error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { restriction: null, error: "Не авторизован" };
  const ownerCheck = await assertDepartmentOwner(supabase, id, user.id);
  if (!ownerCheck.ok) return { restriction: null, error: ownerCheck.error };
  try {
    return { restriction: await departmentDeleteBlock(id), error: null };
  } catch (e) {
    return { restriction: null, error: errorText(e, "Не удалось проверить подразделение") };
  }
}

export async function deleteDepartment(
  id: string,
  opts?: { confirmName?: string },
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован" };

  const ownerCheck = await assertDepartmentOwner(supabase, id, user.id);
  if (!ownerCheck.ok) return { error: ownerCheck.error };

  if (opts?.confirmName !== undefined && opts.confirmName.trim() !== ownerCheck.name.trim()) {
    return { error: "Введите название точно как у отдела" };
  }

  // Разнесённые на подразделение акты списания не стираем молча (раньше их
  // снимал каскад): сначала их переносят на другого плательщика. Подразделение
  // из допродаж не удаляется вовсе.
  try {
    const block = await departmentDeleteBlock(id);
    if (block) return { error: block };
  } catch (e) {
    return { error: errorText(e, "Не удалось проверить подразделение") };
  }

  // `on delete set null` на roles.department_id обнулит привязки автоматически.
  const { error } = await supabase.from("departments").delete().eq("id", id);
  if (error) {
    // Акт разнесли на подразделение между проверкой и удалением: база (FK, 368)
    // удаление не пропустила - объясняем тем же текстом.
    // То же для участия в допродажах - узнаём по имени ограничения, остальные
    // нарушения FK показываем как есть.
    if (isUpsellDepartmentFkError(error)) return { error: UPSELL_DEPARTMENT_DELETE_BLOCK };
    if ((error as { code?: string }).code === "23503") {
      const acts = await departmentWriteoffActs(id).catch(() => 0);
      if (acts > 0) return { error: writeoffActsBlock(acts) };
    }
    return { error: errorText(error, "Не удалось удалить подразделение") };
  }

  revalidatePath("/people/departments");
  revalidatePath("/people/departments/archive");
  revalidatePath("/people/roles");
  return { error: null };
}

export async function setRoleDepartment(
  roleId: string,
  departmentId: string | null,
): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Не авторизован" };

  // previousDepartmentId нужен только для revalidatePath после успеха —
  // саму атомарную операцию делает RPC `set_role_department` (миграция
  // 165): меняет roles.department_id и очищает stale head_role_id
  // в прежнем подразделении в одной транзакции. Это закрывает Codex P2
  // на #299 — раньше cleanup-UPDATE шёл отдельным HTTP-запросом, и его
  // ошибка молча проглатывалась.
  const { data: roleBefore } = await supabase
    .from("roles")
    .select("department_id")
    .eq("id", roleId)
    .maybeSingle();
  const previousDepartmentId = roleBefore?.department_id ?? null;

  // RPC ещё не во вшитых Database-типах (миграция 165 свежая) —
  // cast чтобы развязать pipeline до регенерации `supabase gen types`.
  // `.bind(supabase)` обязателен: без него `this.rest` теряется и
  // SupabaseClient.rpc падает с "Cannot read properties of undefined".
  const rpc = (
    supabase.rpc as unknown as (
      fn: string,
      args: Record<string, unknown>,
    ) => Promise<{ error: { message: string } | null }>
  ).bind(supabase);
  const { error } = await rpc("set_role_department", {
    p_role_id: roleId,
    p_department_id: departmentId,
  });

  if (error) return { error: errorText(error, "Не удалось привязать должность к подразделению") };

  revalidatePath("/people/roles");
  revalidatePath("/people/departments");
  if (departmentId) revalidatePath(`/people/departments/${departmentId}`);
  if (previousDepartmentId && previousDepartmentId !== departmentId)
    revalidatePath(`/people/departments/${previousDepartmentId}`);
  return { error: null };
}
