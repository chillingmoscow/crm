import { createAdminClient } from "@/lib/supabase/admin";
import { errorText } from "@/lib/actions/error-text";
import { emailChangeOutcome } from "@/lib/auth/email-change";
import { translateError } from "@/lib/i18n/translate-error";
import { EmailChangeResult } from "../_components/email-change-result";
import { readLoginEmail } from "../_components/read-login-email";

interface PageProps {
  searchParams: Promise<{ token?: string }>;
}

/**
 * `/auth/confirm-email-change?token=...` — финализация смены email,
 * стартованной из `/profile` через requestEmailChange.
 *
 * Server component: всё происходит до рендера.
 *   1. Валидируем token из query.
 *   2. Находим запись email_change_requests (не consumed, не expired).
 *   3. auth.admin.updateUserById(email, email_confirm: true) — миная
 *      GoTrue email-flow (он шлёт письмо через свой SMTP, у нас не
 *      настроен).
 *   4. Помечаем consumed_at.
 *
 * Кнопка ведёт на
 * `/auth/sign-out?next=/login` чтобы юзер перезалогинился под новым
 * email (а не остался в session со старым).
 */
export default async function ConfirmEmailChangePage({ searchParams }: PageProps) {
  const { token } = await searchParams;

  if (!token || token.length < 8) {
    return (
      <Failure
        title="Ссылка неполная"
        message="Откройте её из письма целиком: нажмите кнопку в письме, а не копируйте адрес."
      />
    );
  }

  // email_change_requests (migration 139) ещё не во вшитых Database
  // типах — cast чтобы развязать pipeline до регенерации.
  type EmailChangeRow = {
    id: string;
    user_id: string;
    new_email: string;
    expires_at: string;
    consumed_at: string | null;
  };

  const admin = createAdminClient();
  const ecr = (admin.from as (t: string) => unknown)(
    "email_change_requests",
  ) as {
    select: (s: string) => {
      eq: (
        col: string,
        v: string,
      ) => {
        maybeSingle: () => Promise<{
          data: EmailChangeRow | null;
          error: { message: string } | null;
        }>;
      };
    };
    update: (patch: Record<string, unknown>) => {
      eq: (col: string, v: string) => {
        is: (col: string, v: null) => Promise<unknown>;
      };
    };
  };

  const { data: row, error: lookupError } = await ecr
    .select("id, user_id, new_email, expires_at, consumed_at")
    .eq("token", token)
    .maybeSingle();

  if (lookupError) {
    console.error("[confirm-email-change] lookup failed:", lookupError);
    return (
      <Failure
        title="Не удалось проверить ссылку"
        message="Попробуйте открыть её ещё раз через минуту."
      />
    );
  }
  if (!row) {
    return (
      <Failure
        title="Ссылка не найдена"
        message="Возможно, она уже использована или заменена новой. Запросите смену почты ещё раз в профиле."
      />
    );
  }
  if (row.consumed_at) {
    // consumed_at ставит и отмена из письма на старый адрес: что было на самом
    // деле, говорит нынешняя почта для входа.
    const outcome = emailChangeOutcome(await readLoginEmail(admin, row.user_id), row.new_email);
    if (outcome === "changed") {
      return (
        <Failure
          title="Ссылка уже использована"
          message="Почта по этой ссылке уже изменена. Входите с новой."
        />
      );
    }
    if (outcome === "not_changed") {
      return (
        <Failure
          title="Запрос уже закрыт"
          message="Почта из этого письма для входа не используется: смену отменили или позже выбрали другую почту. Если она всё ещё нужна, запросите смену ещё раз в профиле."
        />
      );
    }
    return (
      <Failure
        title="Ссылка уже использована"
        message="Смену почты по ней уже подтвердили или отменили. Какая почта сейчас для входа, видно в профиле."
      />
    );
  }
  if (new Date(row.expires_at) < new Date()) {
    return (
      <Failure
        title="Ссылка устарела"
        message="Она работает 1 час. Откройте профиль и запросите смену почты ещё раз."
      />
    );
  }

  // Атомарная смена email через service-role. email_confirm: true —
  // обязательно, иначе GoTrue попытается отправить ещё одно письмо
  // через свой SMTP и упадёт.
  const { error: updateError } = await admin.auth.admin.updateUserById(
    row.user_id,
    { email: row.new_email, email_confirm: true },
  );

  if (updateError) {
    console.error("[confirm-email-change] update failed:", updateError);
    return (
      <Failure
        title="Не удалось сменить почту"
        message={errorText(
          translateError(updateError.message),
          "Почта осталась прежней. Попробуйте открыть ссылку ещё раз через минуту.",
        )}
      />
    );
  }

  // Помечаем consumed (gated on still-pending — guard against double-
  // confirm race).
  await ecr
    .update({ consumed_at: new Date().toISOString() })
    .eq("id", row.id)
    .is("consumed_at", null);

  // Инвалидируем refresh-token'ы юзера (issue #266): другие вкладки
  // с старым email в JWT перестанут refresh'иться → после expiry
  // access-token'а (max 1 час) их форснёт на /login. Best-effort:
  // если RPC упадёт, основной flow (смена email) не блокируем — юзер
  // уже видит «успешно».
  const adminUntyped = admin as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{
      data: number | null;
      error: { message: string } | null;
    }>;
  };
  const { error: invalidateError } = await adminUntyped.rpc(
    "invalidate_user_sessions",
    { p_user_id: row.user_id },
  );
  if (invalidateError) {
    console.error(
      "[confirm-email-change] failed to invalidate sessions:",
      invalidateError,
    );
  }

  return <Success newEmail={row.new_email} />;
}

function Success({ newEmail }: { newEmail: string }) {
  // Кнопка ведёт через /auth/sign-out: иначе middleware видит старую сессию и
  // со входа сразу отправляет на главную.
  return (
    <EmailChangeResult ok title="Почта изменена" href="/auth/sign-out?next=/login" action="Войти">
      Теперь входите с адресом{" "}
      <span className="break-all font-medium text-foreground">{newEmail}</span>
    </EmailChangeResult>
  );
}

function Failure({ title, message }: { title: string; message: string }) {
  return (
    <EmailChangeResult title={title} href="/profile" action="Открыть профиль">
      {message}
    </EmailChangeResult>
  );
}
