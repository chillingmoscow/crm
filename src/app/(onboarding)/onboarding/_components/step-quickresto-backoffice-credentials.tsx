"use client";

import { useState } from "react";
import { KeyRound } from "lucide-react";
import { toast } from "sonner";
import { saveQuickRestoBackOfficeCredentials } from "../actions";
import { QuickRestoField, QuickRestoInstruction, QuickRestoStep } from "./quickresto-step";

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
      toast.error("Введите логин и пароль пользователя бэк-офиса");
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
      toast.error(result.error ?? "Не удалось проверить доступ к бэк-офису");
      return;
    }

    toast.success("Доступ к бэк-офису Quick Resto проверен");
    onNext({ login: login.trim() });
  };

  return (
    <QuickRestoStep
      icon={<KeyRound />}
      title="Доступ Sheerly Bot"
      description="Введите логин и пароль пользователя бэк-офиса Sheerly Bot. Проверим вход и сохраним защищённый ключ доступа, чтобы работать со строками актов."
      stepLabel={stepLabel}
      onBack={onBack}
      nextLabel="Проверить и продолжить"
      onNext={handleContinue}
      loading={loading}
      onSkipIntegration={onSkipIntegration}
    >
      <QuickRestoInstruction>
        <p>
          Используйте отдельного пользователя Sheerly Bot, а не учётную запись владельца. Его права
          ограничивает должность Sheerly.
        </p>
      </QuickRestoInstruction>
      <QuickRestoField label="Логин бэк-офиса" value={login} onChange={setLogin} placeholder="sheerly.bot" />
      <QuickRestoField label="Пароль бэк-офиса" type="password" value={password} onChange={setPassword} />
    </QuickRestoStep>
  );
}
