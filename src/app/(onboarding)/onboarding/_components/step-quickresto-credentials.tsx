"use client";

import { useState } from "react";
import { Loader2, PlugZap } from "lucide-react";
import { toast } from "sonner";
import { saveQuickRestoCredentials, testQuickRestoConnection } from "../actions";

interface Props {
  accountId: string | null;
  initialLogin: string;
  stepLabel?: string;
  onBack: () => void;
  onSkipIntegration?: () => void;
  onNext: (payload: { login: string; connectionId: string }) => void;
}

export function StepQuickRestoCredentials({
  accountId,
  initialLogin,
  stepLabel = "Шаг 4",
  onBack,
  onSkipIntegration,
  onNext,
}: Props) {
  const [login, setLogin] = useState(initialLogin);
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);

  const handleContinue = async () => {
    if (!accountId) {
      toast.error("Сначала создайте аккаунт");
      return;
    }
    if (!login.trim() || !password.trim()) {
      toast.error("Введите логин и пароль Quick Resto");
      return;
    }

    setLoading(true);

    try {
      const saved = await saveQuickRestoCredentials({
        accountId,
        login: login.trim(),
        password: password.trim(),
      });

      if (saved.error || !saved.connectionId) {
        toast.error(saved.error ?? "Не удалось сохранить подключение");
        return;
      }

      const tested = await testQuickRestoConnection({ connectionId: saved.connectionId });

      if (!tested.ok) {
        toast.error(tested.error ?? "Не удалось подключиться к Quick Resto");
        return;
      }

      toast.success("Подключение к Quick Resto успешно");
      onNext({ login: login.trim(), connectionId: saved.connectionId });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Не удалось подключиться к Quick Resto");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-card rounded-2xl border border-border shadow-sm">
      <div className="px-8 pt-8 pb-6 border-b border-border">
        <div className="flex items-center justify-between mb-5">
          <div className="w-12 h-12 rounded-2xl bg-brand/10 flex items-center justify-center">
            <PlugZap className="w-6 h-6 text-brand" />
          </div>
          <span className="text-xs font-medium text-muted-foreground bg-muted/50 px-3 py-1 rounded-full">{stepLabel}</span>
        </div>
        <h1 className="text-2xl font-semibold text-foreground mb-1">Подключение Quick Resto</h1>
        <p className="text-sm text-muted-foreground">Введите данные API-доступа. Их можно найти в Quick Resto: Предприятие → Настройки.</p>
      </div>

      <div className="px-8 py-6 space-y-4">
        <div className="space-y-1.5">
          <label className="text-sm font-medium text-foreground">Логин для API</label>
          <input
            value={login}
            onChange={(e) => setLogin(e.target.value)}
            placeholder="fb417"
            className="h-12 w-full rounded-xl border border-border px-4 text-base sm:text-sm placeholder:text-muted-foreground outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-sm font-medium text-foreground">Пароль для API</label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            className="h-12 w-full rounded-xl border border-border px-4 text-base sm:text-sm placeholder:text-muted-foreground outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
          />
        </div>
      </div>

      <div className="px-8 pb-8 flex gap-3">
        <button
          type="button"
          onClick={onBack}
          className="h-12 flex-1 rounded-xl border border-border bg-card hover:bg-muted/50 text-foreground text-sm font-medium transition-colors"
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
