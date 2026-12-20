"use client";

import { useState } from "react";
import { CheckCircle2, Loader2, PlayCircle } from "lucide-react";
import { toast } from "sonner";
import { runQuickRestoImport } from "../actions";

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
  const summaryView: ImportSummary = summary ?? {
    venuesCreated: 0,
    venuesUpdated: 0,
    rolesCreated: 0,
    rolesUpdated: 0,
    inventoryStoresSynced: 0,
    inventoryGroupsSynced: 0,
    inventoryProductsSynced: 0,
    employeeInvitationsSent: 0,
    employeesAutoCreated: 0,
    employeesAutoUpdated: 0,
    skippedBlockedEmployees: 0,
    skippedNoEmailEmployees: 0,
    skippedMissingRoleEmployees: 0,
    skippedNoVenueEmployees: 0,
    errors: [],
  };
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
  const canFinish = summary !== null;

  const handleRun = async () => {
    if (!accountId) {
      toast.error("Не найден аккаунт для импорта");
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
      toast.error(result.error ?? "Импорт завершился ошибкой");
      return;
    }

    setSummary(result.summary as ImportSummary);
    if (result.status === "success") toast.success("Импорт завершен успешно");
    else toast.warning("Импорт завершен частично");
  };

  return (
    <div className="bg-card rounded-2xl border border-border shadow-sm">
      <div className="px-8 pt-8 pb-6 border-b border-border">
        <div className="flex items-center justify-between mb-5">
          <div className="w-12 h-12 rounded-2xl bg-brand/10 flex items-center justify-center">
            <PlayCircle className="w-6 h-6 text-brand" />
          </div>
          <span className="text-xs font-medium text-muted-foreground bg-muted/50 px-3 py-1 rounded-full">{stepLabel}</span>
        </div>
        <h1 className="text-2xl font-semibold text-foreground mb-1">Импорт данных</h1>
        <p className="text-sm text-muted-foreground">Запустите импорт и дождитесь результата.</p>
      </div>

      <div className="px-8 py-6 space-y-4">
        {!summary && nothingSelected ? (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-700 dark:text-amber-400">
            Для импорта не выбрано ни одной сущности.
          </div>
        ) : summary ? (
          <div className="rounded-xl border border-border bg-muted/50 p-4 space-y-2 text-sm text-foreground">
            <div className="flex items-center gap-2 text-green-700 dark:text-green-400 font-medium">
              <CheckCircle2 className="w-4 h-4" /> Итог импорта
            </div>
            <p>Заведения: создано {summaryView.venuesCreated}, обновлено {summaryView.venuesUpdated}</p>
            <p>Должности: создано {summaryView.rolesCreated}, уже были {summaryView.rolesUpdated}</p>
            <p>Сотрудники: создано {summaryView.employeesAutoCreated}, обновлено {summaryView.employeesAutoUpdated}</p>
            <p>Склады: синхронизировано {summaryView.inventoryStoresSynced}</p>
            <p>Группы ингредиентов: синхронизировано {summaryView.inventoryGroupsSynced}</p>
            <p>Ингредиенты: синхронизировано {summaryView.inventoryProductsSynced}</p>
            {summaryView.warnings && summaryView.warnings.length > 0 ? (
              <div>
                <p className="font-medium text-amber-700 dark:text-amber-400">Предупреждения:</p>
                <ul className="list-disc pl-5">
                  {summaryView.warnings.slice(0, 8).map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
                {summaryView.warnings.length > 8 ? <p>и ещё {summaryView.warnings.length - 8}</p> : null}
              </div>
            ) : null}
            {summaryView.errors.length > 0 ? (
              <div>
                <p className="font-medium text-destructive">Ошибки:</p>
                <ul className="list-disc pl-5">
                  {summaryView.errors.slice(0, 8).map((err) => (
                    <li key={err}>{err}</li>
                  ))}
                </ul>
              </div>
            ) : null}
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
          onClick={summary ? () => onDone({ needsVenueSetup }) : handleRun}
          disabled={summary ? (!canFinish || loading) : (nothingSelected || loading)}
          className="h-12 flex-1 rounded-xl bg-brand hover:bg-brand-hover text-brand-foreground text-sm font-medium transition-colors disabled:opacity-50 flex items-center justify-center"
        >
          {summary ? "Завершить" : (
            <>
              {loading && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
              Запустить импорт
            </>
          )}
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
