import { createAdminClient } from "@/lib/supabase/admin";
import { emailChangeOutcome, type EmailChangeOutcome } from "@/lib/auth/email-change";
import { EmailChangeResult } from "../_components/email-change-result";
import { readLoginEmail } from "../_components/read-login-email";

interface PageProps {
  searchParams: Promise<{ token?: string }>;
}

/**
 * `/auth/revoke-email-change?token=...` — отзыв pending email-change
 * запроса. Открывается из alert-письма на СТАРОМ адресе («Это не я —
 * отозвать»).
 *
 * Безопасность: token знают только два получателя писем — старый email
 * (alert) и новый email (confirm). Любой из них может однократно
 * использовать токен, и оба действия — terminal: после revoke или
 * confirm запись помечается consumed и токен больше не работает.
 *
 * Действие — set consumed_at. Его же ставит confirm, отдельного признака
 * отмены в записи нет, поэтому у использованной ссылки исход узнаём по
 * нынешней почте для входа (`emailChangeOutcome`): сменилась — «слишком
 * поздно, поменяйте пароль», нет — запрос уже закрыт.
 */
export default async function RevokeEmailChangePage({ searchParams }: PageProps) {
  const { token } = await searchParams;

  if (!token || token.length < 8) {
    return (
      <Failure
        title="Ссылка неполная"
        message="Откройте её из письма целиком: нажмите кнопку в письме, а не копируйте адрес."
      />
    );
  }

  // email_change_requests ещё не во вшитых Database типах — cast.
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
      eq: (col: string, v: string) => {
        maybeSingle: () => Promise<{
          data: EmailChangeRow | null;
          error: { message: string } | null;
        }>;
      };
    };
    update: (patch: Record<string, unknown>) => {
      eq: (col: string, v: string) => {
        is: (col: string, v: null) => {
          select: (s: string) => Promise<{
            data: { id: string }[] | null;
            error: { message: string } | null;
          }>;
        };
      };
    };
  };

  const { data: row, error: lookupError } = await ecr
    .select("id, user_id, new_email, expires_at, consumed_at")
    .eq("token", token)
    .maybeSingle();

  if (lookupError) {
    console.error("[revoke-email-change] lookup failed:", lookupError);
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
        message="Возможно, запрос уже отменён или заменён новым."
      />
    );
  }
  if (row.consumed_at) {
    return (
      <AlreadyUsed
        outcome={emailChangeOutcome(await readLoginEmail(admin, row.user_id), row.new_email)}
        newEmail={row.new_email}
      />
    );
  }
  if (new Date(row.expires_at) < new Date()) {
    // Запрос истёк сам — отзывать нечего. Юзеру сообщаем что всё ок.
    return (
      <Success newEmail={row.new_email} expired />
    );
  }

  // Помечаем consumed (с гардом против race с confirm): тот же
  // `is consumed_at null` что и в confirm-роуте — гарантирует что
  // одна из двух операций победит, а не обе.
  //
  // КРИТИЧНО: `.select("id")` обязательно — PostgREST'овский UPDATE
  // без `Prefer: return=representation` отвечает 204 No Content и НЕ
  // даёт узнать сколько строк затронуто. Если confirm успел прокатить
  // тот же row между нашим SELECT и UPDATE — UPDATE вернёт 0 затронутых
  // строк БЕЗ ошибки, и мы покажем «отозвано» при реально успешной
  // смене email. Это и был Codex P1 на #261. `select("id")` форсит
  // `return=representation`, и пустой data сигналит что race проигран.
  const { data: updatedRows, error: updateError } = await ecr
    .update({ consumed_at: new Date().toISOString() })
    .eq("id", row.id)
    .is("consumed_at", null)
    .select("id");

  if (updateError) {
    console.error("[revoke-email-change] update failed:", updateError);
    return (
      <Failure
        title="Не удалось отменить"
        message="Попробуйте открыть ссылку ещё раз через минуту."
      />
    );
  }

  // Race lost: запись успели закрыть между SELECT и UPDATE — подтверждением
  // или второй такой же отменой (двойное нажатие в письме).
  if (!updatedRows || updatedRows.length === 0) {
    return (
      <AlreadyUsed
        outcome={emailChangeOutcome(await readLoginEmail(admin, row.user_id), row.new_email)}
        newEmail={row.new_email}
      />
    );
  }

  return <Success newEmail={row.new_email} />;
}

/** Ссылку уже использовали: подтвердили смену, отменили её или неизвестно. */
function AlreadyUsed({ outcome, newEmail }: { outcome: EmailChangeOutcome; newEmail: string }) {
  if (outcome === "changed") {
    // Это уже инцидент: владелец старой почты узнал постфактум.
    return (
      <Failure
        title="Слишком поздно"
        message="Смена почты уже подтверждена. Если это были не вы, смените пароль через «Забыли пароль?» и напишите в поддержку."
      />
    );
  }
  if (outcome === "not_changed") {
    return (
      <EmailChangeResult ok title="Запрос уже закрыт" href="/login" action="Войти">
        Почта <span className="break-all font-medium text-foreground">{newEmail}</span> для входа не
        используется. Если смену запрашивали не вы, смените пароль: «Забыли пароль?» на странице
        входа.
      </EmailChangeResult>
    );
  }
  return (
    <Failure
      title="Ссылка уже использована"
      message="Смену почты по ней уже подтвердили или отменили. Если её запрашивали не вы, смените пароль через «Забыли пароль?» и напишите в поддержку."
    />
  );
}

function Success({ newEmail, expired }: { newEmail: string; expired?: boolean }) {
  return (
    <EmailChangeResult
      ok
      title={expired ? "Запрос уже устарел" : "Запрос отменён"}
      href="/login"
      action="Войти"
    >
      Почта для входа не изменится на{" "}
      <span className="break-all font-medium text-foreground">{newEmail}</span>. Если смену
      запрашивали не вы, смените пароль: «Забыли пароль?» на странице входа.
    </EmailChangeResult>
  );
}

function Failure({ title, message }: { title: string; message: string }) {
  return (
    <EmailChangeResult title={title} href="/login" action="Войти">
      {message}
    </EmailChangeResult>
  );
}
