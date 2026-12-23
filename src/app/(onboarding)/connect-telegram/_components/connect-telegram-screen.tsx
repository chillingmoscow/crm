"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, Check, Loader2, LogOut, Send } from "lucide-react";
import { AuthHeader } from "@/app/(auth)/_components/auth-ui";
import { SheerlyLogo } from "@/app/(auth)/_components/sheerly-logo";
import { ConnectTelegramButton } from "@/components/telegram/connect-button";
import { Button } from "@/components/ui/button";

const SETTINGS_HREF = "/settings/integrations/telegram";

const STEPS = [
  "Нажмите кнопку: откроется окно Telegram",
  "Подтвердите вход в своём аккаунте",
  "Вернитесь сюда: приложение откроется само",
];

/**
 * Экран-заслон: подключить Telegram или выйти, больше ничего. `trial` — владелец
 * проверяет вход до включения требования: тот же экран, но с возвратом в настройки.
 */
export function ConnectTelegramScreen({ clientId, email, trial = false }: {
  clientId: string;
  email: string | null;
  trial?: boolean;
}) {
  const [connected, setConnected] = useState(false);

  // Полная загрузка: приложение впервые открывается этому входу целиком.
  const enter = () => {
    setConnected(true);
    if (trial) return;
    window.location.replace("/dashboard");
  };

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <header className="flex items-center justify-between gap-4 px-6 py-4 sm:px-12 sm:py-6">
        <SheerlyLogo className="h-7 w-auto" />
        <Button asChild variant="ghost" size="sm" className="touch-target -mr-3 text-muted-foreground">
          {/* prefetch выключен: сам заход на этот адрес завершает вход. */}
          {trial ? (
            <Link href={SETTINGS_HREF}>
              <ArrowLeft className="size-4" />
              К настройкам
            </Link>
          ) : (
            <Link href="/auth/sign-out" prefetch={false}>
              <LogOut className="size-4" />
              Выйти
            </Link>
          )}
        </Button>
      </header>

      <main className="flex flex-1 items-center justify-center px-6 pb-12 pt-6">
        <div className="motion-rise w-full max-w-[400px]">
          {connected && trial ? (
            <div role="status">
              <AuthHeader
                icon={<Check />}
                tone="success"
                title="Вход работает"
                description="Теперь можно включить «Требовать подключение Telegram»"
              />
              <Button asChild size="lg" className="w-full">
                <Link href={SETTINGS_HREF}>Вернуться к настройкам</Link>
              </Button>
            </div>
          ) : connected ? (
            <div role="status">
              <AuthHeader
                icon={<Check />}
                tone="success"
                title="Telegram подключён"
                description={
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="size-4 animate-spin" aria-hidden />
                    Открываем приложение…
                  </span>
                }
              />
            </div>
          ) : (
            <>
              {trial ? (
                <p className="mb-6 rounded-lg bg-brand/10 p-3 text-sm">
                  Пробный вход. Так экран увидят сотрудники без Telegram. Если у вас он уже подключён, войдите в
                  тот же аккаунт: в профиле и чатах ничего не изменится
                </p>
              ) : null}
              <AuthHeader
                icon={<Send />}
                title="Подключите Telegram"
                description={
                  <span className="block text-pretty">
                    Это нужно вашей организации, чтобы приглашать вас в рабочие чаты. Подключить достаточно один раз
                  </span>
                }
              />
              <ol className="mb-8 flex flex-col gap-4">
                {STEPS.map((step, i) => (
                  <li key={step} className="flex items-start gap-3 text-sm">
                    <span
                      aria-hidden
                      className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold tabular-nums"
                    >
                      {i + 1}
                    </span>
                    <span className="pt-0.5">{step}</span>
                  </li>
                ))}
              </ol>

              <ConnectTelegramButton clientId={clientId} connected={false} primary onConnected={enter} />

              <div className="mt-8 border-t border-border pt-6 text-sm text-muted-foreground">
                <p className="font-medium text-foreground">Не получается подключить?</p>
                <p className="mt-1">
                  {trial
                    ? "Проверьте в @BotFather, что адрес этой страницы добавлен в Redirect URIs, а Client ID совпадает с настройками"
                    : "Попросите управляющего вписать ваш Telegram ID в карточке сотрудника, потом обновите эту страницу"}
                </p>
                {email ? (
                  <p className="mt-4 [overflow-wrap:anywhere]">
                    Вы вошли как <span className="font-medium text-foreground">{email}</span>
                  </p>
                ) : null}
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
