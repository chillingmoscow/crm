"use client";

import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";

import { createClient } from "@/lib/supabase/client";
import { linkFailure } from "@/lib/auth/auth-errors";
import { Button } from "@/components/ui/button";
import { useAuthLeave } from "../_components/auth-shell";
import {
  AuthHeader,
  AuthLoading,
  BackToLogin,
  LinkCheckFailed,
  LinkExpired,
} from "../_components/auth-ui";
import { ResendConfirmation } from "../_components/resend-confirmation";

export default function EmailConfirmedPage() {
  const leave = useAuthLeave();
  const [link, setLink] = useState<"checking" | "ready" | "expired" | "retry">("checking");
  const started = useRef(false);

  useEffect(() => {
    // Ссылка одноразовая: вторая проверка назвала бы живую ссылку устаревшей.
    if (started.current) return;
    started.current = true;

    const verifySignup = async () => {
      const supabase = createClient();
      const params = new URLSearchParams(window.location.search);
      const tokenHash = params.get("token_hash");

      if (params.get("error")) {
        setLink("expired");
        return;
      }

      if (tokenHash && params.get("type") === "signup") {
        const { error } = await supabase.auth.verifyOtp({
          token_hash: tokenHash,
          type: "signup",
        });
        if (error) {
          setLink(linkFailure(error));
          return;
        }
        window.history.replaceState(null, "", window.location.pathname);
        setLink("ready");
        return;
      }

      // Без ссылки сюда приходят из /auth/callback (вход уже открыт) и после
      // обновления страницы.
      const { data } = await supabase.auth.getSession();
      setLink(data.session?.user.email_confirmed_at ? "ready" : "expired");
    };

    void verifySignup().catch(() => setLink("retry"));
  }, []);

  if (link === "checking") return <AuthLoading label="Подтверждаем почту" />;
  if (link === "retry") return <LinkCheckFailed />;
  if (link === "expired") {
    return (
      <>
        <LinkExpired description="Ссылка для подтверждения почты устарела или уже использована. Если вы уже подтвердили почту, просто войдите.">
          <ResendConfirmation />
        </LinkExpired>
        <BackToLogin />
      </>
    );
  }

  return (
    <div className="motion-rise">
      <AuthHeader
        icon={<Check />}
        tone="success"
        title="Почта подтверждена"
        description="Аккаунт активирован. Добро пожаловать в Sheerly!"
      />
      <Button className="w-full" onClick={() => leave("/dashboard")}>
        Войти в Sheerly
      </Button>
    </div>
  );
}
