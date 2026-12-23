"use client";

import { Suspense, useEffect, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";

import { SheerlyLogo } from "@/app/(auth)/_components/sheerly-logo";
import { createClient } from "@/lib/supabase/client";
import { unsubscribePushForSignOut } from "@/lib/push/client";
import { clearDeployDrafts } from "@/lib/deploy/client";

/**
 * Клиентская часть /auth/sign-out. Про режим просмотра за другого
 * пользователя здесь намеренно ничего нет: страница-обёртка не пускает
 * сюда, пока он активен (см. ../page.tsx). Выход всегда завершает СВОЮ
 * сессию — других тут не бывает.
 *
 * Suspense-wrapper: Next 15 требует чтобы `useSearchParams()` жил под
 * Suspense — иначе static-prerender падает с «missing-suspense-with-csr-
 * bailout» (Coolify build #260 поймал именно это). Само ожидание params
 * мгновенно (это client-side bailout, не data-fetch), так что fallback
 * показывает тот же спиннер.
 */
export function SignOutRunner() {
  return (
    <Suspense fallback={<SignOutShell />}>
      <SignOutInner />
    </Suspense>
  );
}

function SignOutInner() {
  const router = useRouter();
  const params = useSearchParams();
  const ranRef = useRef(false);

  useEffect(() => {
    if (ranRef.current) return;
    ranRef.current = true;
    const next = params.get("next") || "/login";
    const supabase = createClient();
    // Отписываем браузер от push ДО signOut (server action требует
    // активной сессии). На общем устройстве это не даёт следующему
    // юзеру получать push прежнего владельца.
    // scope: 'local' — без round-trip'а на GoTrue, просто чистим
    // sb-cookies локально. Этого достаточно для нашего case'а
    // (юзер сменил email и хочет залогиниться заново).
    // Черновики форм (безопасная выкатка) — только того, кто вошёл.
    clearDeployDrafts();
    unsubscribePushForSignOut()
      .then(() => supabase.auth.signOut({ scope: "local" }))
      .finally(() => router.replace(next));
  }, [params, router]);

  return <SignOutShell />;
}

function SignOutShell() {
  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-background px-6">
      <SheerlyLogo className="mb-12 h-8 w-auto" />
      <Loader2 className="size-8 animate-spin text-brand" />
    </div>
  );
}
