"use client";

import { useEffect, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Field } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { OptionSelect } from "@/components/ui/option-select";
import { Switch } from "@/components/ui/switch";
import { ProfileSection } from "@/components/shared/profile-section";
import { useSaveSection } from "@/components/shared/save-bar";
import { unwrapAction } from "@/lib/actions/result";
import {
  loadStockActsSettings,
  saveStockActsSettings,
  type StockActsSettings,
} from "../stock-acts-settings-actions";

type RuleRow = { key: number; groupId: string; storeId: string; invalid?: boolean };
type ReasonState = Record<number, { hidden: boolean; photoRequired: boolean }>;

function toRows(settings: StockActsSettings): RuleRow[] {
  return settings.categoryRules.map((r, i) => ({
    key: i,
    groupId: r.groupId,
    storeId: String(r.storeExternalId),
    invalid: r.invalid,
  }));
}

function toReasons(settings: StockActsSettings): ReasonState {
  return Object.fromEntries(
    settings.reasons.map((r) => [r.externalId, { hidden: r.hidden, photoRequired: r.photoRequired }]),
  );
}

/** Подпись категории с родителями: «Кальяны / Табак». */
function groupPaths(groups: StockActsSettings["groups"]): Map<string, string> {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const out = new Map<string, string>();
  for (const g of groups) {
    const parts = [g.name];
    let p = g.parentId ? byId.get(g.parentId) : undefined;
    for (let depth = 0; p && depth < 20; depth++) {
      parts.unshift(p.name);
      p = p.parentId ? byId.get(p.parentId) : undefined;
    }
    out.set(g.id, parts.join(" / "));
  }
  return out;
}

/**
 * «Акты списания» в карточке заведения: склад по умолчанию, исключения
 * «категория каталога → склад» и причины Quick Resto (показ в форме, обязательность фото).
 * Данные грузит сервер; сохраняет общая полоса карточки.
 */
export function StockActsSettings({ venueId, canEdit }: { venueId: string; canEdit: boolean }) {
  const [data, setData] = useState<StockActsSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [defaultStore, setDefaultStore] = useState("");
  const [rows, setRows] = useState<RuleRow[]>([]);
  const [reasons, setReasons] = useState<ReasonState>({});
  const [saving, setSaving] = useState(false);

  const apply = (next: StockActsSettings) => {
    setData(next);
    setDefaultStore(next.defaultStore == null ? "" : String(next.defaultStore));
    setRows(toRows(next));
    setReasons(toReasons(next));
  };

  const load = () => {
    setLoadError(null);
    loadStockActsSettings(venueId)
      .then((r) => apply(unwrapAction(r)))
      .catch((e: unknown) => setLoadError(e instanceof Error ? e.message : "Не удалось загрузить настройки актов"));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venueId]);

  const paths = useMemo(() => groupPaths(data?.groups ?? []), [data]);
  const groupOptions = useMemo(
    () =>
      [...paths.entries()]
        .map(([value, label]) => ({ value, label }))
        .sort((a, b) => a.label.localeCompare(b.label, "ru")),
    [paths],
  );
  const storeOptions = (data?.stores ?? []).map((s) => ({ value: String(s.externalId), label: s.title }));

  const dirty = useMemo(() => {
    if (!data || !canEdit) return false;
    const savedRules = JSON.stringify(data.categoryRules.map((r) => [r.groupId, r.storeExternalId]));
    const nowRules = JSON.stringify(rows.map((r) => [r.groupId, Number(r.storeId)]));
    const savedReasons = JSON.stringify(toReasons(data));
    return (
      defaultStore !== (data.defaultStore == null ? "" : String(data.defaultStore)) ||
      savedRules !== nowRules ||
      savedReasons !== JSON.stringify(reasons)
    );
  }, [data, canEdit, defaultStore, rows, reasons]);

  const incomplete = rows.some((r) => !r.groupId || !r.storeId);
  const hasInvalid = rows.some((r) => r.invalid);
  const hadVisible = (data?.reasons ?? []).some((r) => !r.hidden);
  const noneVisible =
    hadVisible && (data?.reasons ?? []).every((r) => (reasons[r.externalId]?.hidden ?? r.hidden));

  const saveBar = useSaveSection({
    dirty,
    saving,
    blocked: !dirty
      ? null
      : noneVisible
        ? "Оставьте в форме хотя бы одну причину списания"
        : hasInvalid
          ? "Удалите исключения с недоступной категорией или складом"
          : incomplete
            ? "Выберите категорию и склад в каждой строке исключений"
            : null,
    reset: () => data && apply(data),
    save: async () => {
      if (!data || incomplete || hasInvalid || noneVisible) return false;
      setSaving(true);
      try {
        const next = unwrapAction(
          await saveStockActsSettings(venueId, {
            defaultStore: defaultStore === "" ? null : Number(defaultStore),
            categoryRules: rows.map((r) => ({ groupId: r.groupId, storeExternalId: Number(r.storeId) })),
            reasons: data.reasons.map((r) => ({
              externalId: r.externalId,
              hidden: reasons[r.externalId]?.hidden ?? r.hidden,
              photoRequired: reasons[r.externalId]?.photoRequired ?? r.photoRequired,
            })),
          }),
        );
        apply(next);
        toast.success("Настройки актов сохранены");
        return true;
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Не удалось сохранить настройки актов");
        return false;
      } finally {
        setSaving(false);
      }
    },
  });

  const setReason = (id: number, patch: Partial<ReasonState[number]>) =>
    setReasons((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));

  return (
    <ProfileSection
      title="Акты списания"
      description="Склад для строк актов и причины списания из Quick Resto"
      locked={canEdit ? undefined : { tone: "locked", message: "Менять настройки могут те, кто управляет заведениями" }}
    >
      {saveBar}
      {loadError ? (
        <div className="flex items-center justify-between gap-3 text-sm text-destructive">
          <span>{loadError}</span>
          <Button type="button" variant="outline" size="sm" onClick={load}>
            Повторить
          </Button>
        </div>
      ) : !data ? (
        <div role="status" aria-busy="true" aria-label="Загружаем настройки" className="flex flex-col gap-5">
          {[0, 1].map((i) => (
            <div key={i} className="flex flex-col gap-2">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-10 w-full" />
            </div>
          ))}
        </div>
      ) : (
        <fieldset disabled={!canEdit} className="flex min-w-0 flex-col gap-6">
          <Field
            id="stock-acts-default-store"
            label="Склад по умолчанию"
            hint="Туда уходят строки актов, у которых нет исключения по категории"
          >
            {(control) => (
              <OptionSelect
                id={control.id}
                aria-label="Склад по умолчанию"
                value={defaultStore}
                onValueChange={setDefaultStore}
                placeholder="Не выбран"
                options={[{ value: "", label: "Не выбран" }, ...storeOptions]}
              />
            )}
          </Field>

          <div className="flex flex-col gap-3">
            <div>
              <Label>Исключения по категориям</Label>
              <p className="mt-1 text-xs text-muted-foreground">
                Например, табак лежит на своём складе: строки этой категории уходят в отдельный документ
              </p>
            </div>
            {rows.map((row) => (
              <div key={row.key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2">
                <OptionSelect
                  aria-label="Категория каталога"
                  value={row.groupId}
                  onValueChange={(v) => setRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, groupId: v } : r)))}
                  placeholder="Категория"
                  options={[
                    ...(row.groupId && !paths.has(row.groupId) ? [{ value: row.groupId, label: "(недоступно)" }] : []),
                    ...groupOptions.map((o) => ({
                      ...o,
                      disabled: rows.some((r) => r.key !== row.key && r.groupId === o.value),
                    })),
                  ]}
                />
                <OptionSelect
                  aria-label="Склад"
                  value={row.storeId}
                  onValueChange={(v) => setRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, storeId: v } : r)))}
                  placeholder="Склад"
                  options={[
                    ...(row.storeId && !storeOptions.some((o) => o.value === row.storeId)
                      ? [{ value: row.storeId, label: "(недоступно)" }]
                      : []),
                    ...storeOptions,
                  ]}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Убрать исключение"
                  onClick={() => setRows((prev) => prev.filter((r) => r.key !== row.key))}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ))}
            {hasInvalid && (
              <p className="text-xs text-destructive">
                У строк с пометкой «(недоступно)» категория удалена из каталога или склад в архиве — удалите такие строки.
              </p>
            )}
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setRows((prev) => [...prev, { key: Math.max(-1, ...prev.map((r) => r.key)) + 1, groupId: "", storeId: "" }])
                }
              >
                <Plus className="size-4" />
                Добавить исключение
              </Button>
            </div>
          </div>

          <div className="flex flex-col gap-3">
            <div>
              <Label>Причины списания</Label>
              <p className="mt-1 text-xs text-muted-foreground">
                Какие причины Quick Resto видны в форме акта и для каких нужно фото, если списывают с телефона
              </p>
            </div>
            {data.reasons.length === 0 ? (
              <p className="text-sm text-muted-foreground">Причин пока нет — они появятся после синхронизации с Quick Resto</p>
            ) : (
              <div className="flex flex-col divide-y rounded-[10px] border">
                {data.reasons.map((r) => {
                  const state = reasons[r.externalId] ?? { hidden: r.hidden, photoRequired: r.photoRequired };
                  return (
                    <div key={r.externalId} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-3 py-2.5">
                      <span className="min-w-0 text-sm">{r.title}</span>
                      <div className="flex items-center gap-5">
                        <label className="flex items-center gap-2 text-sm">
                          <Switch
                            checked={!state.hidden}
                            onCheckedChange={(v) => setReason(r.externalId, { hidden: !v })}
                            aria-label={`Показывать в форме: ${r.title}`}
                          />
                          Показывать в форме
                        </label>
                        <label className="flex items-center gap-2 text-sm">
                          <Switch
                            checked={state.photoRequired}
                            onCheckedChange={(v) => setReason(r.externalId, { photoRequired: v })}
                            aria-label={`Фото с телефона обязательно: ${r.title}`}
                          />
                          Фото с телефона
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {noneVisible && (
              <p className="text-xs text-destructive">Оставьте в форме хотя бы одну причину списания.</p>
            )}
          </div>
        </fieldset>
      )}
    </ProfileSection>
  );
}
