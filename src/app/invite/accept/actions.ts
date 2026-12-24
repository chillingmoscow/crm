"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { errorText } from "@/lib/actions/error-text";
import { isRateLimited, linkFailure, RATE_LIMIT_MESSAGE } from "@/lib/auth/auth-errors";
import { isPasswordAcceptable, PASSWORD_RULE_TEXT } from "@/lib/auth/password";
import { translateError } from "@/lib/i18n/translate-error";
import { queueAcceptedInvitationChats } from "@/lib/people/chat-invites-queue";

/**
 * Принимает invite-токен + пароль и завершает onboarding юзера:
 *
 *   1. Валидирует token (pending, не истёк).
 *   2. Проверяет существует ли user с этим email:
 *      • если есть — sign-in по паролю (если пароль не подошёл — error).
 *      • если нет — создаёт через admin.auth.admin.createUser
 *        (с email_confirm=true, чтобы не дёргать GoTrue email-flow),
 *        затем sign-in.
 *   3. Принимает ВСЕ pending-invitations этого email (multi-tenant —
 *      если юзер пришёл по одному из, активируем все его membership'ы).
 *      Дублирует /invite — там та же логика для уже-залогиненного юзера.
 *   4. Помечает invitations.status='accepted'.
 *   5. Возвращает success — клиент сам редиректит на /profile?welcome=1.
 *
 * Возвращает `{ error: string | null; redirect?: string }`. redirect
 * клиент использует для router.push после успеха.
 */
export async function acceptInvitation(
  token: string,
  password: string,
): Promise<{ error: string | null; redirect?: string }> {
  if (!token || token.length < 8) return { error: "Ссылка некорректна" };
  if (!password) return { error: "Введите пароль" };

  const admin = createAdminClient();

  // 1. Lookup invitation by token. Используем admin client — service_role
  //    bypassит RLS (мы не хотим public read-policy на invitations,
  //    это leak'нет email'ы pending-инвайтов через перебор UUID).
  const { data: invitation, error: lookupError } = await admin
    .from("invitations")
    .select("id, venue_id, role_id, email, status, expires_at")
    .eq("token", token)
    .maybeSingle();

  if (lookupError) return { error: "Не удалось проверить приглашение. Попробуйте ещё раз через минуту." };
  if (!invitation) return { error: "Ссылка не найдена. Возможно, она уже использована или отозвана." };
  if (invitation.status !== "pending") {
    return { error: "Приглашение уже принято или отменено." };
  }
  if (new Date(invitation.expires_at) < new Date()) {
    return { error: "Срок действия ссылки истёк. Попросите администратора прислать новое приглашение." };
  }

  const email = invitation.email.toLowerCase();

  // 2. Существует ли user с таким email? Через RPC (миграция 151) —
  //    listUsers() возвращает только первую страницу, на больших базах
  //    existing-юзера пропустит и попытается createUser, который потом
  //    упадёт на «already registered» (Codex P1 на #271).
  //
  //    Cast'им весь admin (не .rpc как функцию) чтобы сохранить
  //    this-binding — иначе runtime упадёт «Cannot read this».
  const adminUntyped = admin as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{
      data: string | null;
      error: { message: string } | null;
    }>;
  };
  const { data: existingUserId } = await adminUntyped.rpc(
    "lookup_user_id_by_email",
    { p_email: email },
  );
  const existing = existingUserId ? { id: existingUserId } : null;

  let userId: string;
  if (existing) {
    // Sign-in под существующим. Пароль — текущий пароль юзера, не из
    // invite-формы. Если юзер забыл — пусть восстановит через
    // /forgot-password, потом снова откроет ссылку приглашения.
    userId = existing.id;
    // Исключение: placeholder-сотрудник, которому задали реальный email
    // через setImportedStaffEmailAndInvite (флаг needs_password_setup) —
    // своего пароля у него ещё нет. Ставим введённый пароль через admin и
    // снимаем флаг. Безопасно: флаг проставил авторизованный инвайтер на
    // юзера без пароля; после первого использования он сбрасывается.
    const { data: existingAuthUser } = await admin.auth.admin.getUserById(userId);
    const meta =
      (existingAuthUser?.user?.user_metadata as Record<string, unknown> | undefined) ?? {};
    if (meta.needs_password_setup === true) {
      if (!isPasswordAcceptable(password)) return { error: PASSWORD_RULE_TEXT };
      const { error: setPwError } = await admin.auth.admin.updateUserById(userId, {
        password,
        email_confirm: true,
        user_metadata: { ...meta, needs_password_setup: false },
      });
      if (setPwError) {
        console.error("[acceptInvitation] set password failed:", setPwError);
        return { error: errorText(translateError(setPwError.message), "Не удалось сохранить пароль. Попробуйте ещё раз.") };
      }
    }
  } else {
    // Правило — только для нового пароля: старый пароль входящего проверяет сам вход.
    if (!isPasswordAcceptable(password)) return { error: PASSWORD_RULE_TEXT };
    // Создаём через admin API. email_confirm: true — чтобы GoTrue не
    // отправлял подтверждающее письмо через свой SMTP (у нас он не
    // настроен; этот же паттерн уже в /auth/confirm-email-change).
    const { data: created, error: createError } =
      await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { invited_via: "custom_flow" },
      });
    if (createError || !created?.user) {
      console.error("[acceptInvitation] create user failed:", createError);
      return { error: errorText(translateError(createError?.message), "Не удалось создать аккаунт. Попробуйте ещё раз.") };
    }
    userId = created.user.id;
  }

  // 3. Sign-in устанавливает сессию-куки в браузере. Для этого
  //    нужен серверный client (createClient — он же читает/пишет cookies
  //    через next/headers). Service_role не умеет sign-in пароль —
  //    только regular client.
  const supabase = await createClient();
  const { error: signInError } = await supabase.auth.signInWithPassword({
    email,
    password,
  });
  if (signInError) {
    // Лимит попыток и сбой связи — не повод говорить о неверном пароле.
    if (isRateLimited(signInError)) return { error: RATE_LIMIT_MESSAGE };
    if (linkFailure(signInError) === "retry") {
      return { error: "Не удалось войти. Попробуйте ещё раз через минуту." };
    }
    // Для existing user'а с неправильным паролем — понятный текст.
    if (existing) {
      return {
        error: "Этот email уже зарегистрирован. Если это вы — введите свой существующий пароль или восстановите его через «Забыли пароль?» на странице входа.",
      };
    }
    console.error("[acceptInvitation] sign-in failed:", signInError);
    return { error: errorText(translateError(signInError.message), "Аккаунт создан, но войти не получилось. Попробуйте ещё раз с тем же паролем.") };
  }

  // 4. Принимаем ВСЕ pending-invitations этого email (multi-tenant
  //    pattern из /invite). Текущая invitation тоже сюда попадает.
  const nowIso = new Date().toISOString();
  const { data: pending } = await admin
    .from("invitations")
    .select("id, venue_id, role_id, chat_invites, created_at")
    .ilike("email", email)
    .eq("status", "pending")
    .gt("expires_at", nowIso);
  const pendingList = (pending ?? []) as Array<{
    id: string;
    venue_id: string;
    role_id: string;
    chat_invites: boolean;
    created_at: string;
  }>;

  if (pendingList.length > 0) {
    await admin.from("user_venue_roles").upsert(
      pendingList.map((inv) => ({
        user_id: userId,
        venue_id: inv.venue_id,
        role_id: inv.role_id,
        status: "active" as const,
      })),
      { onConflict: "user_id,venue_id" },
    );

    await admin
      .from("invitations")
      .update({ status: "accepted" })
      .in(
        "id",
        pendingList.map((inv) => inv.id),
      );

    // Принял приглашение — приглашаем в Telegram-чаты должности, как при
    // найме кандидата (до принятия учётной записи нет, приглашать некого).
    await queueAcceptedInvitationChats({ userId, email, invitations: pendingList });
  }

  // 5. Активный venue юзера = тот, который из текущей invitation
  //    (тот, по которой он пришёл).
  await admin
    .from("profiles")
    .update({ active_venue_id: invitation.venue_id })
    .eq("id", userId);

  // 6. Проверяем заполненность профиля — если нет, добавляем welcome-
  //    notification в колокольчик (раньше показывали баннер на /profile,
  //    но он перегружал верх страницы — юзер просил вынести в bell).
  const { data: profile } = await admin
    .from("profiles")
    .select("first_name, last_name, phone, telegram_id")
    .eq("id", userId)
    .maybeSingle();

  const profileComplete =
    !!profile?.first_name &&
    !!profile?.last_name &&
    !!profile?.phone &&
    !!profile?.telegram_id;

  if (!existing && !profileComplete) {
    // Только для новых юзеров (existing=false) — old user'ы и так
    // в системе и не нуждаются в onboarding-toast'е. Best-effort:
    // если insert упадёт, не блокируем редирект (notification-это
    // приятный bonus, не critical).
    try {
      await admin.from("notifications").insert({
        user_id: userId,
        type: "staff.welcome",
        title: "Добро пожаловать в команду!",
        body: "Заполните профиль, чтобы коллеги могли вас узнать, а руководство — поздравить с днём рождения и быстро связаться. Это займёт минуту.",
        link: "/profile",
        category: "staff",
      });
    } catch (e) {
      console.error("[acceptInvitation] welcome notification failed:", e);
    }
  }

  return {
    error: null,
    redirect: profileComplete ? "/dashboard" : "/profile",
  };
}
