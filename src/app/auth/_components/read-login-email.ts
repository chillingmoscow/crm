import type { createAdminClient } from "@/lib/supabase/admin";

/** Нынешняя почта для входа; `null` — прочитать не удалось. Только сервер. */
export async function readLoginEmail(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
): Promise<string | null> {
  try {
    const { data, error } = await admin.auth.admin.getUserById(userId);
    if (error) throw error;
    return data.user?.email ?? null;
  } catch (error) {
    console.error("[email-change] login email lookup failed:", error);
    return null;
  }
}
