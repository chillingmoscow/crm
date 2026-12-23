"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Loader2 } from "lucide-react";

import { createClient } from "@/lib/supabase/client";
import { isRateLimited, RATE_LIMIT_MESSAGE } from "@/lib/auth/auth-errors";
import { Button } from "@/components/ui/button";
import { AuthAlert, AuthTextField } from "./auth-ui";

const schema = z.object({ email: z.string().email("Проверьте адрес почты") });

/**
 * «Прислать новую» для подтверждения почты. Текст после отправки не говорит,
 * есть ли такая почта в системе. Полной тайны это не даёт: частые запросы
 * сервер ограничивает только для почты, которая ждёт подтверждения.
 */
export function ResendConfirmation() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });

  const onSubmit = async ({ email }: z.infer<typeof schema>) => {
    setLoading(true);
    setError(null);
    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || window.location.origin;
    const { error: sendError } = await createClient().auth.resend({
      type: "signup",
      email,
      options: { emailRedirectTo: `${siteUrl}/auth/callback?next=/email-confirmed` },
    });
    setLoading(false);
    if (sendError) {
      setError(
        isRateLimited(sendError)
          ? RATE_LIMIT_MESSAGE
          : "Не удалось отправить письмо. Попробуйте ещё раз.",
      );
      return;
    }
    setSentTo(email);
  };

  if (sentTo) {
    return (
      <p role="status" className="text-sm">
        Если почта <span className="break-all font-medium">{sentTo}</span> ждёт подтверждения, новая
        ссылка придёт в течение пары минут. Проверьте и папку «Спам».
      </p>
    );
  }

  return (
    <>
      {error && <AuthAlert>{error}</AuthAlert>}
      <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-6">
        <AuthTextField
          id="email"
          label="Почта"
          type="email"
          placeholder="name@example.com"
          autoComplete="email"
          registration={register("email")}
          error={errors.email?.message}
        />
        <Button type="submit" disabled={loading} className="w-full">
          {loading && <Loader2 className="size-4 animate-spin" aria-hidden />}
          Прислать новую
        </Button>
      </form>
    </>
  );
}
