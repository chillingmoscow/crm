"use client";

import { useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, UserCog } from "lucide-react";
import { toast } from "sonner";
import { verifyQuickRestoBotEmployee } from "../actions";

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
    <div className="bg-card rounded-2xl border border-border shadow-sm">
      <div className="px-8 pt-8 pb-6 border-b border-border">
        <div className="flex items-center justify-between mb-5">
          <div className="w-12 h-12 rounded-2xl bg-brand/10 flex items-center justify-center">
            <UserCog className="w-6 h-6 text-brand" />
          </div>
          <span className="text-xs font-medium text-muted-foreground bg-muted/50 px-3 py-1 rounded-full">{stepLabel}</span>
        </div>
        <h1 className="text-2xl font-semibold text-foreground mb-1">Сотрудник Sheerly Bot</h1>
        <p className="text-sm text-muted-foreground">
          Создайте отдельного сотрудника для сервисного доступа. Так действия Sheerly будут отделены от владельца
          и ограничены правами должности.
        </p>
      </div>

      <div className="px-8 py-6 space-y-4">
        <div className="rounded-xl border border-border bg-muted/50 px-4 py-4 text-sm text-foreground space-y-3">
          <p className="font-medium text-foreground">В Quick Resto создайте сотрудника «Sheerly Bot».</p>
          <ol className="list-decimal pl-5 space-y-1">
            <li>Откройте Персонал → Сотрудники.</li>
            <li>Создайте сотрудника с именем Sheerly Bot.</li>
            <li>Назначьте ему должность Sheerly.</li>
            <li>Создайте для него пользователя бэк-офиса с логином и паролем.</li>
          </ol>
        </div>

        {checkResult?.ok ? (
          <div className="rounded-xl border border-green-500/30 bg-green-500/10 px-4 py-3 text-xs text-green-700 dark:text-green-400">
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
              <div>
                <p>Найден: {checkResult.employeeName}</p>
                <p>Должность: {checkResult.roleTitle}</p>
                {checkResult.login ? <p>Логин бэк-офиса: {checkResult.login}</p> : null}
              </div>
            </div>
          </div>
        ) : null}

        {checkResult && !checkResult.ok ? (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-700 dark:text-amber-400">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <p>{checkResult.error}</p>
            </div>
          </div>
        ) : null}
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
          onClick={handleCheck}
          className="h-12 flex-1 rounded-xl bg-brand hover:bg-brand-hover text-brand-foreground text-sm font-medium transition-colors flex items-center justify-center disabled:opacity-50"
        >
          {loading && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
          Проверить сотрудника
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
