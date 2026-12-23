"use client";

import { useState } from "react";
import { CheckCircle2, UserCog } from "lucide-react";
import { toast } from "sonner";
import { verifyQuickRestoBotEmployee } from "../actions";
import { QuickRestoInstruction, QuickRestoStep, QuickRestoStepWarning } from "./quickresto-step";

interface Props {
  accountId: string | null;
  connectionId: string | null;
  roleExternalId: number | null;
  stepLabel?: string;
  onBack: () => void;
  onSkipIntegration?: () => void;
  onNext: (payload: { employeeId: number; login: string | null }) => void;
}

export function StepQuickRestoBotEmployee({
  accountId,
  connectionId,
  roleExternalId,
  stepLabel = "Шаг 6",
  onBack,
  onSkipIntegration,
  onNext,
}: Props) {
  const [loading, setLoading] = useState(false);
  const [checkResult, setCheckResult] = useState<{
    ok: boolean;
    employeeId: number | null;
    employeeName: string | null;
    roleTitle: string | null;
    login: string | null;
    error: string | null;
  } | null>(null);

  const handleCheck = async () => {
    setLoading(true);
    const result = await verifyQuickRestoBotEmployee({ accountId, connectionId, roleExternalId });
    setLoading(false);
    setCheckResult(result);

    if (!result.ok || !result.employeeId) {
      toast.error(result.error ?? "Не удалось проверить сотрудника Sheerly Bot");
      return;
    }

    toast.success("Сотрудник Sheerly Bot найден");
    onNext({ employeeId: result.employeeId, login: result.login });
  };

  return (
    <QuickRestoStep
      icon={<UserCog />}
      title="Сотрудник Sheerly Bot"
      description="Создайте отдельного сотрудника для Sheerly. Так его действия отделены от владельца и ограничены правами должности."
      stepLabel={stepLabel}
      onBack={onBack}
      nextLabel="Проверить сотрудника"
      onNext={handleCheck}
      loading={loading}
      onSkipIntegration={onSkipIntegration}
    >
      <QuickRestoInstruction>
        <p className="font-medium">В Quick Resto создайте сотрудника «Sheerly Bot».</p>
        <ol className="list-decimal space-y-1 pl-5">
          <li>Откройте Персонал → Сотрудники.</li>
          <li>Создайте сотрудника с именем Sheerly Bot.</li>
          <li>Назначьте ему должность Sheerly.</li>
          <li>Создайте для него пользователя бэк-офиса с логином и паролем.</li>
        </ol>
      </QuickRestoInstruction>

      {checkResult?.ok ? (
        <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
          <div className="min-w-0 break-words">
            <p>Найден: {checkResult.employeeName}</p>
            <p>Должность: {checkResult.roleTitle}</p>
            {checkResult.login ? <p>Логин бэк-офиса: {checkResult.login}</p> : null}
          </div>
        </div>
      ) : null}

      {checkResult && !checkResult.ok ? (
        <QuickRestoStepWarning>
          <p>{checkResult.error}</p>
        </QuickRestoStepWarning>
      ) : null}
    </QuickRestoStep>
  );
}
