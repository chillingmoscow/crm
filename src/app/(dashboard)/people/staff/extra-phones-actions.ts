"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { actionResult } from "@/lib/actions/result";
import { writeAuditEvent } from "@/lib/audit/write";
import { asLooseDb } from "@/lib/supabase/loose";
import {
  createClient,
  getCachedActiveAccountId,
  getCachedPermissionChecker,
  getCachedUser,
} from "@/lib/supabase/server";

const schema = z
  .array(
    z.object({
      phone: z.string().trim().min(1, "Введите номер").max(32, "Номер слишком длинный"),
      label: z.string().trim().max(100, "Комментарий не длиннее 100 символов"),
    }),
  )
  .max(10, "Не больше 10 дополнительных номеров");

/** Заменяет дополнительные номера сотрудника (номер + для чего он). */
export async function saveStaffExtraPhones(userId: string, phones: { phone: string; label: string }[]) {
  return actionResult(async () => {
    const [user, can, accountId, supabase] = await Promise.all([
      getCachedUser(),
      getCachedPermissionChecker(),
      getCachedActiveAccountId(),
      createClient(),
    ]);
    if (!user) throw new Error("Войдите в систему");
    if (!can("people.edit_staff")) throw new Error("Нет права редактировать сотрудников");
    const parsed = schema.safeParse(phones);
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Проверьте номера");
    const { error } = await asLooseDb(supabase).rpc("staff_set_extra_phones", {
      p_user: z.string().uuid().parse(userId),
      p_phones: parsed.data,
    });
    if (error) throw new Error(error.message);
    if (accountId) {
      await writeAuditEvent({
        accountId,
        userId: user.id,
        actionCode: "staff.extra_phones.updated",
        entityType: "staff",
        entityId: userId,
        details: { count: parsed.data.length },
      });
    }
    revalidatePath(`/people/staff/${userId}`);
    return parsed.data.length;
  }, "Не удалось сохранить номера");
}
