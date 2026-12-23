"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { createClient } from "@/lib/supabase/client";
import { isRateLimited, linkFailure, RATE_LIMIT_MESSAGE } from "@/lib/auth/auth-errors";
import { safeAuthRedirectPath } from "@/lib/auth/redirects";
import { Button } from "@/components/ui/button";
import { useAuthLeave } from "../_components/auth-shell";
import { AuthLoading, LinkCheckFailed, LinkExpired } from "../_components/auth-ui";
import { NewPasswordForm } from "../_components/new-password-form";

function mapSupabaseError(error: { message: string; status?: number; code?: string }) {
  if (isRateLimited(error)) return RATE_LIMIT_MESSAGE;
  const lower = error.message.toLowerCase();
  if (lower.includes("new password should be different from the old password")) {
    return "Новый пароль должен отличаться от старого.";
  }
  return "Не удалось сохранить пароль. Попробуйте ещё раз.";
}

function SetPasswordContent() {
  const searchParams = useSearchParams();
  const leave = useAuthLeave();
  const [link, setLink] = useState<"checking" | "ready" | "expired" | "retry">("checking");
  const [email, setEmail] = useState<string | null>(null);
  const failed = searchParams.has("error");

  // Сессию ставит /auth/confirm по ссылке из приглашения. По устаревшей он
  // возвращает сюда с `?error=`, даже если в браузере открыт чей-то вход.
  useEffect(() => {
    if (failed) return;
    let mounted = true;
    const check = async () => {
      const supabase = createClient();
      const { data, error } = await supabase.auth.getSession();
      if (!mounted) return;
      if (error && linkFailure(error) === "retry") {
        setLink("retry");
        return;
      }
      setEmail(data.session?.user.email ?? null);
      setLink(data.session ? "ready" : "expired");
    };
    void check().catch(() => {
      if (mounted) setLink("retry");
    });
    return () => {
      mounted = false;
    };
  }, [failed]);

  const save = async (password: string) => {
    const supabase = createClient();
    const { error } = await supabase.auth.updateUser({ password });
    if (error) return mapSupabaseError(error);
    // Пароль сохранён — в приложение (принять приглашение, онбординг):
    // обычно /invite?invitation=ID, только путь на своём сайте.
    leave(safeAuthRedirectPath(searchParams.get("next")));
    return null;
  };

  if (failed || link === "expired") {
    return (
      <LinkExpired
        title="Приглашение не открылось"
        description="Ссылка устарела или уже использована. Попросите того, кто вас пригласил, отправить приглашение ещё раз: в разделе «Сотрудники»."
      >
        <p className="mb-6 text-sm text-muted-foreground">
          Уже создали пароль? Тогда новая ссылка не нужна, просто войдите.
        </p>
        <Button asChild className="w-full">
          <Link href="/login">Войти</Link>
        </Button>
      </LinkExpired>
    );
  }
  if (link === "retry") return <LinkCheckFailed />;
  if (link === "checking") return <AuthLoading label="Проверяем приглашение" />;

  return (
    <NewPasswordForm
      title="Создайте пароль"
      description="С ним вы будете входить в Sheerly."
      submitLabel="Продолжить"
      email={email}
      onSave={save}
    />
  );
}

export default function SetPasswordPage() {
  return (
    <Suspense fallback={<AuthLoading label="Проверяем приглашение" />}>
      <SetPasswordContent />
    </Suspense>
  );
}
