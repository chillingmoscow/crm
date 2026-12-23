import "server-only";

import { getHomeContext } from "@/lib/home/context";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { countMyChatsToJoin } from "@/lib/telegram-chats/mine";
import { loadTelegramLogin } from "@/lib/telegram-login/settings";

import { myTodos, type MyProfileFields, type MyTodo } from "./my-todo-text";

type Role = { requires_medical_book: boolean } | null;
type Person = { medical_required: boolean | null; medical_state: "missing" | "present"; valid_until: string | null };
type Card = { roles: Role; payroll_automation_people: Person | Person[] | null };

/**
 * Свои незаполненные данные. Служебный клиент: контакты и дату рождения из
 * `profiles` пользовательский клиент не читает (360), а состояние медкнижки
 * видно только с правом настройки зарплаты — все запросы только по себе.
 */
export async function loadMyTodos(): Promise<MyTodo[]> {
  const ctx = await getHomeContext();
  if (!ctx) return [];
  const db = asLooseDb(createAdminClient());
  const [profile, membership, card, details] = await Promise.all([
    db.from<MyProfileFields>("profiles").select("avatar_url,birth_date,phone,telegram_id").eq("id", ctx.userId).maybeSingle(),
    db
      .from<{ roles: Role }>("user_venue_roles")
      .select("roles(requires_medical_book)")
      .eq("user_id", ctx.userId)
      .eq("venue_id", ctx.venueId)
      .eq("status", "active")
      .maybeSingle(),
    db
      .from<Card>("payroll_employees")
      .select("roles(requires_medical_book),payroll_automation_people(medical_required,medical_state,valid_until)")
      .eq("account_id", ctx.accountId)
      .eq("venue_id", ctx.venueId)
      .eq("local_user_id", ctx.userId)
      .eq("active", true)
      .maybeSingle(),
    db
      .from<{ medical_book_date: string | null }>("staff_account_details")
      .select("medical_book_date")
      .eq("account_id", ctx.accountId)
      .eq("user_id", ctx.userId)
      .maybeSingle(),
  ]);
  const error = profile.error ?? membership.error ?? card.error ?? details.error;
  if (error) throw new Error(error.message);
  if (!profile.data || !membership.data) return [];

  const people = card.data?.payroll_automation_people;
  const person = Array.isArray(people) ? people[0] : people;
  // Должность зарплатной карточки важнее: по ней считаются штрафы. У карточки
  // без должности — отметка самой медкнижки («Не требуется»).
  const required =
    card.data?.roles?.requires_medical_book ??
    person?.medical_required ??
    membership.data.roles?.requires_medical_book ??
    false;
  // Без строки зарплаты книжка «есть», если в личной карточке записан срок.
  const validUntil = person ? person.valid_until : (details.data?.medical_book_date ?? null);
  const present = person ? person.medical_state === "present" : validUntil !== null;

  const soon = new Date(`${ctx.calendarDay}T00:00:00Z`);
  soon.setUTCDate(soon.getUTCDate() + 30);
  const telegramLogin = !profile.data.telegram_id?.trim() && !!(await loadTelegramLogin(ctx.userId));
  // Сбой чтения чатов не прячет остальные пункты.
  const chatsToJoin = await countMyChatsToJoin(ctx.accountId, ctx.userId).catch((e) => {
    console.error("[home] my chats:", e);
    return 0;
  });
  return myTodos(profile.data, { required, present, validUntil }, ctx.calendarDay, soon.toISOString().slice(0, 10), telegramLogin, chatsToJoin);
}
