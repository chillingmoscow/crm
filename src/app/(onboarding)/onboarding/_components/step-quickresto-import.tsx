"use client";

import { useState } from "react";
import { CheckCircle2, PlayCircle } from "lucide-react";
import { toast } from "sonner";
import { runQuickRestoImport } from "../actions";
import { QuickRestoInstruction, QuickRestoStep, QuickRestoStepWarning } from "./quickresto-step";

interface ImportSummary {
  venuesCreated: number;
  venuesUpdated: number;
  rolesCreated: number;
  rolesUpdated: number;
  inventoryStoresSynced: number;
  inventoryGroupsSynced: number;
  inventoryProductsSynced: number;
  employeeInvitationsSent: number;
  employeesAutoCreated: number;
  employeesAutoUpdated: number;
  skippedBlockedEmployees: number;
  skippedNoEmailEmployees: number;
  skippedMissingRoleEmployees: number;
  skippedNoVenueEmployees: number;
  errors: string[];
  warnings?: string[];
}

interface Props {
  accountId: string | null;
  connectionId: string | null;
  stepLabel?: string;
  importVenues: boolean;
  importRoles: boolean;
  importEmployees: boolean;
  importStores: boolean;
  importIngredientGroups: boolean;
  importIngredients: boolean;
  selectedVenueExternalIds: number[];
  selectedRoleExternalIds: number[];
  selectedEmployeeExternalIds: number[];
  onBack: () => void;
  onSkipIntegration?: () => void;
  onDone: (payload?: { needsVenueSetup: boolean }) => void;
}

export function StepQuickRestoImport({
  accountId,
  connectionId,
  stepLabel = "Шаг 6",
  importVenues,
  importRoles,
  importEmployees,
  importStores,
  importIngredientGroups,
  importIngredients,
  selectedVenueExternalIds,
  selectedRoleExternalIds,
  selectedEmployeeExternalIds,
  onBack,
  onSkipIntegration,
  onDone,
}: Props) {
  const [loading, setLoading] = useState(false);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const selectedAny =
    (importVenues && selectedVenueExternalIds.length > 0) ||
    (importRoles && selectedRoleExternalIds.length > 0) ||
    (importEmployees && selectedEmployeeExternalIds.length > 0) ||
    importStores ||
    importIngredientGroups ||
    importIngredients;

  const needsVenueSetup =
    summary !== null && summary.venuesCreated + summary.venuesUpdated === 0;
  const nothingSelected = !selectedAny;

  const handleRun = async () => {
    if (!accountId) {
      toast.error("Не найден аккаунт для загрузки");
      return;
    }

    setLoading(true);
    const result = await runQuickRestoImport({
      accountId,
      connectionId,
      importVenues,
      importRoles,
      importEmployees,
      importStores,
      importIngredientGroups,
      importIngredients,
      selectedVenueExternalIds,
      selectedRoleExternalIds,
      selectedEmployeeExternalIds,
    });
    setLoading(false);

    if (result.error || !result.summary) {
      toast.error(result.error ?? "Не удалось загрузить данные");
      return;
    }

    setSummary(result.summary as ImportSummary);
    if (result.status === "success") toast.success("Данные загружены");
    else toast.warning("Загрузилось не всё");
  };

  return (
    <QuickRestoStep
      icon={<PlayCircle />}
      title="Загрузка данных"
      description="Запустите загрузку и дождитесь результата."
      stepLabel={stepLabel}
      onBack={onBack}
      nextLabel={summary ? "Завершить" : "Запустить загрузку"}
      onNext={summary ? () => onDone({ needsVenueSetup }) : handleRun}
      loading={loading}
      nextDisabled={!summary && nothingSelected}
      onSkipIntegration={onSkipIntegration}
    >
      {!summary && nothingSelected ? (
        <QuickRestoStepWarning>
          <p>Ничего не выбрано. Вернитесь назад и отметьте, что загрузить.</p>
        </QuickRestoStepWarning>
      ) : null}
      {summary ? (
        <>
          <QuickRestoInstruction>
            <p className="flex items-center gap-2 font-medium text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="size-4 shrink-0" aria-hidden /> Загрузка закончена
            </p>
            <ul className="flex flex-col gap-1">
              <li>Заведения: создано {summary.venuesCreated}, обновлено {summary.venuesUpdated}</li>
              <li>Должности: создано {summary.rolesCreated}, уже были {summary.rolesUpdated}</li>
              <li>Сотрудники: создано {summary.employeesAutoCreated}, обновлено {summary.employeesAutoUpdated}</li>
              <li>Склады: загружено {summary.inventoryStoresSynced}</li>
              <li>Группы ингредиентов: загружено {summary.inventoryGroupsSynced}</li>
              <li>Ингредиенты: загружено {summary.inventoryProductsSynced}</li>
            </ul>
          </QuickRestoInstruction>
          {summary.warnings && summary.warnings.length > 0 ? (
            <QuickRestoStepWarning>
              <p className="font-medium">Обратите внимание</p>
              <ul className="list-disc break-words pl-5">
                {summary.warnings.slice(0, 8).map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
              {summary.warnings.length > 8 ? <p>и ещё {summary.warnings.length - 8}</p> : null}
            </QuickRestoStepWarning>
          ) : null}
          {summary.errors.length > 0 ? (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm">
              <p className="font-medium text-destructive">Не загрузилось</p>
              <ul className="mt-1 list-disc break-words pl-5">
                {summary.errors.slice(0, 8).map((err) => (
                  <li key={err}>{err}</li>
                ))}
              </ul>
              {summary.errors.length > 8 ? <p>и ещё {summary.errors.length - 8}</p> : null}
            </div>
          ) : null}
        </>
      ) : null}
    </QuickRestoStep>
  );
}
