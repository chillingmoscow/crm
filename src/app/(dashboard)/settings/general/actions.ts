"use server";

import { revalidatePath } from "next/cache";

import { actionResult } from "@/lib/actions/result";
import { normalizeAmountRoundingScale } from "@/lib/format/amount";
import { TIMEZONES } from "@/lib/constants";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import {
  createClient,
  getCachedActiveAccountId,
  getCachedPermissionChecker,
} from "@/lib/supabase/server";

/** Меняются только переданные настройки. */
type GeneralSettingsPatch = {
  amountRoundingScale?: number;
  timezone?: string;
  aiSuggestions?: boolean;
};

async function updateGeneralSettingsImpl(patch: GeneralSettingsPatch) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Не авторизован");

  const [accountId, can] = await Promise.all([
    getCachedActiveAccountId(),
    getCachedPermissionChecker(),
  ]);
  const allowed = can("settings.manage_integrations");
  if (!accountId) throw new Error("Не удалось определить активный аккаунт");
  if (!allowed) throw new Error("Недостаточно прав");

  // Пояс — только из списка интерфейса: все они от UTC+0 до UTC+12, и ручные
  // операции (полночь UTC) остаются в своём дне.
  const { amountRoundingScale, timezone, aiSuggestions } = patch;
  if (timezone !== undefined && !TIMEZONES.some((t) => t.value === timezone)) {
    throw new Error("Выберите часовой пояс из списка");
  }
  const update = {
    ...(amountRoundingScale === undefined
      ? {}
      : { amount_rounding_scale: normalizeAmountRoundingScale(amountRoundingScale) }),
    ...(timezone === undefined ? {} : { timezone }),
    ...(aiSuggestions === undefined
      ? {}
      : { inventory_ai_suggestions_enabled: aiSuggestions === true }),
  };
  if (Object.keys(update).length === 0) return;
  const admin = asLooseDb(createAdminClient());
  const { error } = await admin.from("accounts").update(update).eq("id", accountId);

  if (error) throw error;
  revalidatePath("/settings/general");
  revalidatePath("/finance");
  revalidatePath("/finance/transactions");
  revalidatePath("/finance/categories");
  revalidatePath("/finance/counterparties");
  revalidatePath("/finance/accounts");
  revalidatePath("/catalog/ingredients");
  revalidatePath("/documents/inventory");
  revalidatePath("/documents/inventory/[id]/results", "page");
}

// Действие возвращает ошибку текстом, а не исключением: в рабочей сборке Next.js
// заменяет текст брошенного исключения английской заглушкой (см. lib/actions/result).
export async function updateGeneralSettings(patch: GeneralSettingsPatch) {
  return actionResult(() => updateGeneralSettingsImpl(patch), "Не удалось сохранить настройки");
}
