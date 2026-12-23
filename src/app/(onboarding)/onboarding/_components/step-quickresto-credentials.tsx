"use client";

import { useState } from "react";
import { PlugZap } from "lucide-react";
import { toast } from "sonner";
import { saveQuickRestoCredentials, testQuickRestoConnection } from "../actions";
import { QuickRestoField, QuickRestoStep } from "./quickresto-step";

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
    <QuickRestoStep
      icon={<PlugZap />}
      title="Подключение Quick Resto"
      description="Введите данные API-доступа. Их можно найти в Quick Resto: Предприятие → Настройки."
      stepLabel={stepLabel}
      onBack={onBack}
      nextLabel="Проверить и продолжить"
      onNext={handleContinue}
      loading={loading}
      onSkipIntegration={onSkipIntegration}
    >
      <QuickRestoField label="Логин для API" value={login} onChange={setLogin} placeholder="fb417" />
      <QuickRestoField label="Пароль для API" type="password" value={password} onChange={setPassword} />
    </QuickRestoStep>
  );
}
