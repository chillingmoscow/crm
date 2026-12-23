"use client";

import { useState } from "react";
import { CheckCircle2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { verifyQuickRestoBotRole } from "../actions";
import { QuickRestoInstruction, QuickRestoStep, QuickRestoStepWarning } from "./quickresto-step";

interface Props {
  accountId: string | null;
  connectionId: string | null;
  stepLabel?: string;
  onBack: () => void;
  onSkipIntegration?: () => void;
  onNext: (payload: { roleId: number }) => void;
}

const REQUIRED_RIGHTS = [
  "Приходные накладные",
  "Расходные накладные",
  "Внутренние перемещения",
  "Акты списания",
  "Акты приготовления",
  "Акты разбора",
  "Акты переработки",
  "Акты инвентаризации",
];

export function StepQuickRestoBotRole({
  accountId,
  connectionId,
  stepLabel = "Шаг 5",
  onBack,
  onSkipIntegration,
  onNext,
}: Props) {
  const [loading, setLoading] = useState(false);
  const [checkResult, setCheckResult] = useState<{
    ok: boolean;
    roleId: number | null;
    missingRights: Array<{ code: string; label: string }>;
    backOfficeUser: boolean;
    error: string | null;
  } | null>(null);

  const handleCheck = async () => {
    setLoading(true);
    const result = await verifyQuickRestoBotRole({ accountId, connectionId });
    setLoading(false);
    setCheckResult(result);

    if (!result.ok || !result.roleId) {
      toast.error(result.error ?? "Не удалось проверить должность Sheerly");
      return;
    }

    toast.success("Должность Sheerly найдена и права подходят");
    onNext({ roleId: result.roleId });
  };

  return (
    <QuickRestoStep
      icon={<ShieldCheck />}
      title="Должность для Sheerly"
      description="Обычный доступ Quick Resto не даёт менять строки актов инвентаризации. Поэтому нужен отдельный пользователь бэк-офиса с ограниченными правами: от его имени Sheerly работает с актами."
      stepLabel={stepLabel}
      onBack={onBack}
      nextLabel="Проверить должность"
      onNext={handleCheck}
      loading={loading}
      onSkipIntegration={onSkipIntegration}
    >
      <QuickRestoInstruction>
        <p className="font-medium">В Quick Resto создайте должность «Sheerly».</p>
        <ol className="list-decimal space-y-1 pl-5">
          <li>Откройте Персонал → Должности.</li>
          <li>Создайте должность с названием Sheerly.</li>
          <li>Включите доступ к бэк-офису.</li>
          <li>В разделе «Складские документы» поставьте режим «Изменение» для нужных документов.</li>
        </ol>
        <div>
          <p className="mb-2 text-[13px] text-muted-foreground">Какие права проверим</p>
          <ul className="grid gap-1 sm:grid-cols-2">
            {REQUIRED_RIGHTS.map((right) => (
              <li key={right} className="flex items-center gap-2 text-[13px]">
                <CheckCircle2 className="size-3.5 shrink-0 text-brand" aria-hidden />
                {right}
              </li>
            ))}
          </ul>
        </div>
      </QuickRestoInstruction>

      {checkResult && !checkResult.ok ? (
        <QuickRestoStepWarning>
          <p>{checkResult.error}</p>
          {!checkResult.backOfficeUser ? <p>Не включён доступ к бэк-офису.</p> : null}
          {checkResult.missingRights.length > 0 ? (
            <div>
              <p>Не хватает прав:</p>
              <ul className="list-disc pl-5">
                {checkResult.missingRights.map((right) => (
                  <li key={right.code}>{right.label}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </QuickRestoStepWarning>
      ) : null}
    </QuickRestoStep>
  );
}
