"use client";

import { useState } from "react";
import { KeyRound, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { saveQuickRestoBackOfficeCredentials } from "../actions";

interface Props {
  accountId: string | null;
  connectionId: string | null;
  initialLogin?: string | null;
  stepLabel?: string;
  onBack: () => void;
  onSkipIntegration?: () => void;
  onNext: (payload: { login: string }) => void;
}

export function StepQuickRestoBackOfficeCredentials({
  accountId,
  connectionId,
  initialLogin,
  stepLabel = "Шаг 7",
  onBack,
  onSkipIntegration,
  onNext,
}: Props) {
  const [login, setLogin] = useState(initialLogin ?? "");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);

  const handleContinue = async () => {
    if (!login.trim() || !password.trim()) {
      toast.error("Введите логин и пароль back-office пользователя");
      return;
    }

    setLoading(true);
    const result = await saveQuickRestoBackOfficeCredentials({
      accountId,
      connectionId,
      login: login.trim(),
      password,
    });
    setLoading(false);

    if (!result.ok) {
      toast.error(result.error ?? "Не удалось проверить back-office доступ");
      return;
    }

    toast.success("Back-office доступ Quick Resto проверен");
    onNext({ login: login.trim() });
  };

  return (
    <div className="bg-card rounded-2xl border border-border shadow-sm">
      <div className="px-8 pt-8 pb-6 border-b border-border">
        <div className="flex items-center justify-between mb-5">
          <div className="w-12 h-12 rounded-2xl bg-brand/10 flex items-center justify-center">
            <KeyRound className="w-6 h-6 text-brand" />
          </div>
          <span className="text-xs font-medium text-muted-foreground bg-muted/50 px-3 py-1 rounded-full">{stepLabel}</span>
        </div>
        <h1 className="text-2xl font-semibold text-foreground mb-1">Доступ Sheerly Bot</h1>
        <p className="text-sm text-muted-foreground">
          Введите логин и пароль back-office пользователя Sheerly Bot. Мы проверим авторизацию и сохраним
          защищённый токен доступа, чтобы работать со строками актов, которые Quick Resto не открывает через публичный API.
        </p>
      </div>

      <div className="px-8 py-6 space-y-4">
        <div className="rounded-xl border border-brand/20 bg-brand/10 px-4 py-3 text-xs text-brand">
          Используйте отдельного пользователя Sheerly Bot, а не учетную запись владельца. Права этого пользователя
          должны быть ограничены должностью Sheerly.
        </div>

        <div className="space-y-1.5">
          <label className="text-sm font-medium text-foreground">Логин бэк-офиса</label>
          <input
            value={login}
            onChange={(event) => setLogin(event.target.value)}
            placeholder="sheerly.bot"
            className="h-12 w-full rounded-xl border border-border px-4 text-base sm:text-sm placeholder:text-muted-foreground outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-sm font-medium text-foreground">Пароль бэк-офиса</label>
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="••••••••"
            className="h-12 w-full rounded-xl border border-border px-4 text-base sm:text-sm placeholder:text-muted-foreground outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
          />
        </div>
      </div>

      <div className="px-8 pb-8 flex gap-3">
        <button
          type="button"
          onClick={onBack}
          disabled={loading}
          className="h-12 flex-1 rounded-xl border border-border bg-card hover:bg-muted/50 text-foreground text-sm font-medium transition-colors disabled:opacity-50"
        >
          Назад
        </button>
        <button
          type="button"
          disabled={loading}
          onClick={handleContinue}
          className="h-12 flex-1 rounded-xl bg-brand hover:bg-brand-hover text-brand-foreground text-sm font-medium transition-colors flex items-center justify-center disabled:opacity-50"
        >
          {loading && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
          Проверить и продолжить
        </button>
      </div>
      {onSkipIntegration ? (
        <div className="px-8 pb-8 -mt-4">
          <button
            type="button"
            onClick={onSkipIntegration}
            className="text-sm text-muted-foreground hover:text-foreground underline underline-offset-2"
          >
            Пропустить интеграцию и заполнить вручную
          </button>
        </div>
      ) : null}
    </div>
  );
}
