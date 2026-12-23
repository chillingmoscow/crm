"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check } from "lucide-react";

import { createClient } from "@/lib/supabase/client";
import { isRateLimited, linkFailure, RATE_LIMIT_MESSAGE } from "@/lib/auth/auth-errors";
import { Button } from "@/components/ui/button";
import {
  AuthHeader,
  AuthLoading,
  BackToLogin,
  LinkCheckFailed,
  LinkExpired,
} from "../_components/auth-ui";
import { NewPasswordForm } from "../_components/new-password-form";

function mapSupabaseResetError(error: { message: string; status?: number; code?: string }) {
  if (isRateLimited(error)) return RATE_LIMIT_MESSAGE;
  const lower = error.message.toLowerCase();
  if (lower.includes("new password should be different from the old password")) {
    return "Новый пароль должен отличаться от старого.";
  }
  return "Не удалось обновить пароль. Попробуйте ещё раз.";
}

type LinkState = "checking" | "ready" | "expired" | "retry";

export default function ResetPasswordPage() {
  const [done, setDone] = useState(false);
  const [link, setLink] = useState<LinkState>("checking");
  const [email, setEmail] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    // Ссылка одноразовая: повторная проверка (двойной эффект в разработке)
    // назвала бы живую ссылку устаревшей.
    if (started.current) return;
    started.current = true;

    const prepareRecoverySession = async () => {
      const supabase = createClient();
      const params = new URLSearchParams(window.location.search);
      const tokenHash = params.get("token_hash");

      if (params.get("error")) {
        setLink("expired");
        return;
      }

      // Сначала ссылка, потом открытый вход: иначе по устаревшей ссылке
      // пароль поменялся бы у того, кто сейчас вошёл в этом браузере.
      if (tokenHash && params.get("type") === "recovery") {
        const { data, error } = await supabase.auth.verifyOtp({
          token_hash: tokenHash,
          type: "recovery",
        });
        if (error) {
          setLink(linkFailure(error));
          return;
        }
        // Обновление страницы не должно проверять использованную ссылку ещё раз.
        window.history.replaceState(null, "", window.location.pathname);
        setEmail(data.user?.email ?? null);
        setLink("ready");
        return;
      }

      const { data } = await supabase.auth.getSession();
      setEmail(data.session?.user.email ?? null);
      setLink(data.session ? "ready" : "expired");
    };

    void prepareRecoverySession().catch(() => setLink("retry"));
  }, []);

  const save = async (password: string) => {
    const supabase = createClient();
    const { error } = await supabase.auth.updateUser({ password });
    if (error) return mapSupabaseResetError(error);
    setDone(true);
    return null;
  };

  if (link === "checking") return <AuthLoading label="Проверяем ссылку" />;
  if (link === "retry") return <LinkCheckFailed />;
  if (link === "expired") {
    return (
      <>
        <LinkExpired description="Ссылка для нового пароля устарела или уже использована. Запросите новую: она придёт на почту.">
          <Button asChild className="w-full">
            <Link href="/forgot-password">Прислать новую</Link>
          </Button>
        </LinkExpired>
        <BackToLogin />
      </>
    );
  }

  if (done) {
    return (
      <div className="motion-rise">
        <AuthHeader
          icon={<Check />}
          tone="success"
          title="Пароль обновлён"
          description="Теперь войдите с новым паролем."
        />
        <Button asChild className="w-full">
          <Link href="/login">Войти</Link>
        </Button>
      </div>
    );
  }

  return (
    <>
      <NewPasswordForm
        title="Новый пароль"
        description="Придумайте пароль, которого не было раньше."
        submitLabel="Сохранить"
        email={email}
        onSave={save}
      />
      <BackToLogin />
    </>
  );
}
