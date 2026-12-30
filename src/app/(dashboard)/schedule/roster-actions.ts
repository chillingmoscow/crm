"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { DEEPSEEK_MODELS, getDeepseekClient } from "@/lib/ai/deepseek-client";
import { actionErrorMessage, actionResult } from "@/lib/actions/result";
import { validDate } from "@/lib/sales/time";
import { MAX_ROSTER_TEXT, readRosterReply, ROSTER_PROMPT, type RosterText } from "@/lib/schedule/roster-text";
import { asLooseDb } from "@/lib/supabase/loose";
import { createClient, getCachedPermissions, getCachedUser } from "@/lib/supabase/server";

/** Те же права, что проверяет создание смены по шаблону (325). */
async function requirePlanner() {
  const [user, permissions] = await Promise.all([getCachedUser(), getCachedPermissions()]);
  if (!user) throw new Error("Не авторизован");
  if (!["schedule.view_all", "schedule.shift_create", "schedule.shift_assign"].every((p) => permissions.includes(p)))
    throw new Error("Нет права назначать смены");
}

async function readRosterImpl(text: string): Promise<RosterText> {
  const value = z
    .string()
    .trim()
    .min(1, "Вставьте сообщение с графиком")
    .max(MAX_ROSTER_TEXT, "Сообщение слишком длинное. Вставьте график на один месяц")
    .parse(text);
  await requirePlanner();
  if (!process.env.DEEPSEEK_API_KEY) throw new Error("Чтение графика не настроено: нет ключа нейросети");
  let reply: string;
  try {
    // Наружу уходит только вставленный текст: людей и смены сопоставляет приложение.
    const response = await getDeepseekClient().chat.completions.create(
      {
        model: DEEPSEEK_MODELS.chat,
        temperature: 0,
        max_tokens: 8000,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: ROSTER_PROMPT },
          { role: "user", content: value },
        ],
      },
      { timeout: 90_000, maxRetries: 1 },
    );
    reply = response.choices[0]?.message?.content ?? "";
  } catch (error) {
    console.error("[schedule] roster read failed", error instanceof Error ? error.message : error);
    throw new Error("Нейросеть не ответила. Попробуйте ещё раз через минуту");
  }
  return readRosterReply(reply, value);
}

const slotInput = z
  .array(
    z.object({
      template_id: z.string().uuid(),
      template_version: z.number().int().positive(),
      date: z.string().refine(validDate),
      user_id: z.string().uuid().nullable(),
      payroll_employee_id: z.string().uuid().nullable(),
      payroll_model_id: z.string().uuid().nullable(),
    }),
  )
  .min(1)
  .max(200);
export type RosterSlot = z.infer<typeof slotInput>[number];
export type RosterCreated = {
  created: string[];
  failed: { date: string; template_id: string; error: string }[];
};

/**
 * Черновики по одному, той же командой, что и «поставить сотрудника в шаблон».
 * Отказ по одной смене остальным не мешает; повтор безопасен — занятое место
 * база второй раз не займёт.
 */
async function createRosterShiftsImpl(input: RosterSlot[]): Promise<RosterCreated> {
  const slots = slotInput.parse(input);
  await requirePlanner();
  const db = asLooseDb(await createClient());
  const result: RosterCreated = { created: [], failed: [] };
  for (const slot of slots) {
    const { data, error } = await db.rpc("schedule_create_template_slot", { p_input: slot });
    const id = (data as { id?: string } | null)?.id;
    if (error || !id)
      result.failed.push({
        date: slot.date,
        template_id: slot.template_id,
        error: actionErrorMessage(error, "Не удалось создать смену"),
      });
    else result.created.push(id);
  }
  if (result.created.length) revalidatePath("/schedule");
  return result;
}

export async function readRoster(text: string) {
  return actionResult(() => readRosterImpl(text), "Не удалось прочитать график");
}
export async function createRosterShifts(slots: RosterSlot[]) {
  return actionResult(() => createRosterShiftsImpl(slots), "Не удалось создать смены");
}
