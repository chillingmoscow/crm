"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ListChecks } from "lucide-react";
import { toast } from "sonner";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { loadQuickRestoOptions } from "../actions";
import { QuickRestoStep, QuickRestoStepWarning } from "./quickresto-step";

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
  onUpdate: (patch: {
    importVenues?: boolean;
    importRoles?: boolean;
    importEmployees?: boolean;
    importStores?: boolean;
    importIngredientGroups?: boolean;
    importIngredients?: boolean;
    selectedVenueExternalIds?: number[];
    selectedRoleExternalIds?: number[];
    selectedEmployeeExternalIds?: number[];
  }) => void;
  onBack: () => void;
  onSkipIntegration?: () => void;
  onNext: () => void;
}

type VenueOption = { id: number; name: string; address: string };
type RoleOption = { id: number; title: string; systemRole: string | null };
type EmployeeOption = { id: number; fullName: string; blocked: boolean };
type Stage = "entities" | "venues" | "roles" | "employees";

export function StepQuickRestoOptions({
  accountId,
  connectionId,
  stepLabel = "Шаг 5",
  importVenues,
  importRoles,
  importEmployees,
  importStores,
  importIngredientGroups,
  importIngredients,
  selectedVenueExternalIds,
  selectedRoleExternalIds,
  selectedEmployeeExternalIds,
  onUpdate,
  onBack,
  onSkipIntegration,
  onNext,
}: Props) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [venues, setVenues] = useState<VenueOption[]>([]);
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [stage, setStage] = useState<Stage>("entities");
  const prefilledRef = useRef(false);
  const selectedVenueCountRef = useRef(selectedVenueExternalIds.length);
  const selectedRoleCountRef = useRef(selectedRoleExternalIds.length);
  const selectedEmployeeCountRef = useRef(selectedEmployeeExternalIds.length);
  const onUpdateRef = useRef(onUpdate);

  useEffect(() => {
    selectedVenueCountRef.current = selectedVenueExternalIds.length;
    selectedRoleCountRef.current = selectedRoleExternalIds.length;
    selectedEmployeeCountRef.current = selectedEmployeeExternalIds.length;
  }, [selectedVenueExternalIds.length, selectedRoleExternalIds.length, selectedEmployeeExternalIds.length]);

  useEffect(() => {
    onUpdateRef.current = onUpdate;
  }, [onUpdate]);

  useEffect(() => {
    prefilledRef.current = false;
  }, [accountId, connectionId]);

  useEffect(() => {
    let alive = true;

    const load = async () => {
      if (!accountId && !connectionId) {
        setLoadError("Сначала сохраните данные доступа Quick Resto");
        setLoading(false);
        return;
      }
      setLoading(true);
      setLoadError(null);
      const result = await loadQuickRestoOptions({ accountId: accountId ?? undefined, connectionId });
      if (!alive) return;

      if (result.error) {
        setLoadError(result.error);
        toast.warning(result.error);
      }

      setVenues(result.venues);
      setRoles(result.roles);
      setEmployees(result.employees);

      if (!prefilledRef.current) {
        const patch: {
          selectedVenueExternalIds?: number[];
          selectedRoleExternalIds?: number[];
          selectedEmployeeExternalIds?: number[];
        } = {};

        if (selectedVenueCountRef.current === 0) {
          patch.selectedVenueExternalIds = result.venues.map((v) => v.id);
        }
        if (selectedRoleCountRef.current === 0) {
          patch.selectedRoleExternalIds = result.roles
            .filter((r) => r.systemRole === "Custom")
            .map((r) => r.id);
        }
        if (selectedEmployeeCountRef.current === 0) {
          patch.selectedEmployeeExternalIds = result.employees
            .filter((e) => !e.blocked)
            .map((e) => e.id);
        }

        if (
          patch.selectedVenueExternalIds ||
          patch.selectedRoleExternalIds ||
          patch.selectedEmployeeExternalIds
        ) {
          onUpdateRef.current(patch);
        }

        prefilledRef.current = true;
      }

      setLoading(false);
    };

    load();
    return () => {
      alive = false;
    };
  }, [
    accountId,
    connectionId,
    reloadToken,
  ]);

  const flow = useMemo<Stage[]>(() => {
    const next: Stage[] = [];
    if (importVenues) next.push("venues");
    if (importRoles) next.push("roles");
    if (importEmployees) next.push("employees");
    return next;
  }, [importEmployees, importRoles, importVenues]);

  const stageTitle = (() => {
    switch (stage) {
      case "entities":
        return "Что загрузить";
      case "venues":
        return "Заведения";
      case "roles":
        return "Должности";
      case "employees":
        return "Сотрудники";
      default:
        return "Что импортировать";
    }
  })();

  const stageHint = (() => {
    switch (stage) {
      case "entities":
        return "Выберите, какие данные забрать из Quick Resto. Для заведений, должностей и сотрудников можно будет отметить конкретные записи.";
      case "venues":
        return "Выберите заведения из Quick Resto, которые нужно создать в системе.";
      case "roles":
        return "Выберите должности. Обычно нужны только созданные вами, без системных.";
      case "employees":
        return "Выберите сотрудников для переноса.";
      default:
        return "";
    }
  })();

  const toggle = (
    current: number[],
    nextId: number,
    checked: boolean,
    key: "selectedVenueExternalIds" | "selectedRoleExternalIds" | "selectedEmployeeExternalIds"
  ) => {
    const set = new Set(current);
    if (checked) set.add(nextId);
    else set.delete(nextId);
    const patch: {
      selectedVenueExternalIds?: number[];
      selectedRoleExternalIds?: number[];
      selectedEmployeeExternalIds?: number[];
    } = {};
    patch[key] = Array.from(set);
    onUpdate(patch);
  };

  const setAll = (
    key: "selectedVenueExternalIds" | "selectedRoleExternalIds" | "selectedEmployeeExternalIds",
    ids: number[]
  ) => {
    const patch: {
      selectedVenueExternalIds?: number[];
      selectedRoleExternalIds?: number[];
      selectedEmployeeExternalIds?: number[];
    } = {};
    patch[key] = ids;
    onUpdate(patch);
  };

  const goBackStage = () => {
    if (stage === "entities") {
      onBack();
      return;
    }

    const index = flow.indexOf(stage);
    if (index <= 0) {
      setStage("entities");
      return;
    }

    setStage(flow[index - 1]);
  };

  const goNextStage = () => {
    if (stage === "entities") {
      if (
        !importVenues &&
        !importRoles &&
        !importEmployees &&
        !importStores &&
        !importIngredientGroups &&
        !importIngredients
      ) {
        toast.error("Выберите, что загрузить");
        return;
      }

      if (flow.length === 0) {
        onNext();
        return;
      }

      setStage(flow[0]);
      return;
    }

    if (stage === "venues" && venues.length === 0) {
      onUpdate({
        importVenues: false,
        selectedVenueExternalIds: [],
      });
      toast.info("В Quick Resto не найдено заведений, пропускаем шаг");

      if (importRoles) {
        setStage("roles");
      } else if (importEmployees) {
        setStage("employees");
      } else {
        onNext();
      }
      return;
    }

    if (stage === "venues" && selectedVenueExternalIds.length === 0) {
      toast.error("Выберите минимум одно заведение");
      return;
    }
    if (stage === "roles" && roles.length > 0 && selectedRoleExternalIds.length === 0) {
      toast.error("Выберите минимум одну должность");
      return;
    }
    if (stage === "employees" && employees.length > 0 && selectedEmployeeExternalIds.length === 0) {
      toast.error("Выберите минимум одного сотрудника");
      return;
    }

    const index = flow.indexOf(stage);
    const isLast = index === flow.length - 1;
    if (isLast) {
      onNext();
      return;
    }

    setStage(flow[index + 1]);
  };

  return (
    <QuickRestoStep
      icon={<ListChecks />}
      title={stageTitle}
      description={stageHint}
      stepLabel={stepLabel}
      onBack={goBackStage}
      nextLabel={
        stage === "entities" ? "Продолжить" : flow.indexOf(stage) === flow.length - 1 ? "К загрузке" : "Далее"
      }
      onNext={goNextStage}
      nextDisabled={loading}
      onSkipIntegration={onSkipIntegration}
    >
      {!loading && loadError ? (
        <QuickRestoStepWarning>
          <p>{loadError}</p>
          <button
            type="button"
            className="touch-target self-start font-medium underline underline-offset-2"
            onClick={() => setReloadToken((v) => v + 1)}
          >
            Повторить загрузку
          </button>
        </QuickRestoStepWarning>
      ) : null}

      {loading ? (
        <div role="status" aria-busy="true" aria-label="Загружаем данные из Quick Resto" className="flex flex-col gap-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-11 rounded-lg" />
          ))}
        </div>
      ) : null}

      {!loading && stage === "entities" ? (
        <div className="flex flex-col gap-2">
          <OptionRow checked={importVenues} onChange={(v) => onUpdate({ importVenues: v })}>Заведения</OptionRow>
          <OptionRow checked={importRoles} onChange={(v) => onUpdate({ importRoles: v })}>Должности</OptionRow>
          <OptionRow checked={importEmployees} onChange={(v) => onUpdate({ importEmployees: v })}>Сотрудники</OptionRow>
          <OptionRow checked={importStores} onChange={(v) => onUpdate({ importStores: v })}>Склады</OptionRow>
          <OptionRow checked={importIngredientGroups} onChange={(v) => onUpdate({ importIngredientGroups: v })}>
            Группы ингредиентов
          </OptionRow>
          <OptionRow checked={importIngredients} onChange={(v) => onUpdate({ importIngredients: v })}>Ингредиенты</OptionRow>
        </div>
      ) : null}

      {!loading && stage === "venues" ? (
        venues.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            В Quick Resto не найдено заведений. Нажмите «Далее», чтобы продолжить без них.
          </p>
        ) : (
          <OptionPicker
            selected={selectedVenueExternalIds.length}
            total={venues.length}
            allLabel="Выбрать все"
            onAll={() => setAll("selectedVenueExternalIds", venues.map((v) => v.id))}
            onClear={() => setAll("selectedVenueExternalIds", [])}
          >
            {venues.map((venue) => (
              <OptionRow
                key={venue.id}
                checked={selectedVenueExternalIds.includes(venue.id)}
                onChange={(v) => toggle(selectedVenueExternalIds, venue.id, v, "selectedVenueExternalIds")}
              >
                {venue.name}
                {venue.address ? <span className="block text-[13px] text-muted-foreground">{venue.address}</span> : null}
              </OptionRow>
            ))}
          </OptionPicker>
        )
      ) : null}

      {!loading && stage === "roles" ? (
        <OptionPicker
          selected={selectedRoleExternalIds.length}
          total={roles.length}
          allLabel="Выбрать созданные вами"
          onAll={() =>
            setAll("selectedRoleExternalIds", roles.filter((r) => r.systemRole === "Custom").map((r) => r.id))
          }
          onClear={() => setAll("selectedRoleExternalIds", [])}
        >
          {roles.map((role) => (
            <OptionRow
              key={role.id}
              checked={selectedRoleExternalIds.includes(role.id)}
              onChange={(v) => toggle(selectedRoleExternalIds, role.id, v, "selectedRoleExternalIds")}
              badge={
                role.systemRole && role.systemRole !== "Custom" ? <StatusBadge tone="neutral">Системная</StatusBadge> : null
              }
            >
              {role.title}
            </OptionRow>
          ))}
        </OptionPicker>
      ) : null}

      {!loading && stage === "employees" ? (
        <OptionPicker
          selected={selectedEmployeeExternalIds.length}
          total={employees.length}
          allLabel="Выбрать активных"
          onAll={() =>
            setAll("selectedEmployeeExternalIds", employees.filter((e) => !e.blocked).map((e) => e.id))
          }
          onClear={() => setAll("selectedEmployeeExternalIds", [])}
        >
          {employees.map((employee) => (
            <OptionRow
              key={employee.id}
              checked={selectedEmployeeExternalIds.includes(employee.id)}
              onChange={(v) => toggle(selectedEmployeeExternalIds, employee.id, v, "selectedEmployeeExternalIds")}
              badge={employee.blocked ? <StatusBadge tone="neutral">Заблокирован</StatusBadge> : null}
            >
              {employee.fullName}
            </OptionRow>
          ))}
        </OptionPicker>
      ) : null}
    </QuickRestoStep>
  );
}

/** Строка выбора: нажимается целиком; бейдж переносится под длинное имя. */
function OptionRow({
  checked,
  onChange,
  badge,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm">
      <Checkbox checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 break-words">{children}</span>
        {badge}
      </span>
    </label>
  );
}

/** Список с «Выбрано: 3 из 8» и кнопками выбора сверху. */
function OptionPicker({
  selected,
  total,
  allLabel,
  onAll,
  onClear,
  children,
}: {
  selected: number;
  total: number;
  allLabel: string;
  onAll: () => void;
  onClear: () => void;
  children: ReactNode;
}) {
  const link = "touch-target font-medium text-brand hover:underline";
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[13px]">
        <span className="text-muted-foreground">Выбрано: {selected} из {total}</span>
        <span className="flex items-center gap-4">
          <button type="button" className={link} onClick={onAll}>{allLabel}</button>
          <button type="button" className={link} onClick={onClear}>Очистить</button>
        </span>
      </div>
      <div className="flex max-h-[50dvh] flex-col gap-2 overflow-y-auto">{children}</div>
    </div>
  );
}
