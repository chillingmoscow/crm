"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Combobox } from "@/components/finance/combobox";
import { ProfileSection } from "@/components/shared/profile-section";
import { useSaveSection } from "@/components/shared/save-bar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OptionSelect } from "@/components/ui/option-select";
import { unwrapAction } from "@/lib/actions/result";
import { countRu } from "@/lib/format/plural";
import { randomUuid } from "@/lib/hall/uuid";
import { ruleFor, type ProcessingTemplate } from "@/lib/stock/acts/processing";
import {
  loadProcessingSettings,
  saveProcessingSettings,
  type ProcessingSettings as Settings,
} from "../stock-acts-settings-actions";

type Row = { key: string; category: string; productId: string };
type Draft = { id: string; name: string; from: string; to: string; rows: Row[] };

const toDrafts = (templates: ProcessingTemplate[]): Draft[] =>
  templates.map((t) => ({
    id: t.id,
    name: t.name,
    from: String(t.fromStore),
    to: String(t.toStore),
    rows: t.rules.map((r) => ({ key: r.category, ...r })),
  }));
const toTemplates = (drafts: Draft[]): ProcessingTemplate[] =>
  drafts.map((d) => ({
    id: d.id,
    name: d.name.trim(),
    fromStore: Number(d.from),
    toStore: Number(d.to),
    rules: d.rows.map((r) => ({ category: r.category, productId: r.productId })),
  }));
const emptyRow = (): Row => ({ key: randomUuid(), category: "", productId: "" });

/** Чего не хватает в шаблоне; null — можно сохранять. */
function draftIssue(d: Draft, settings: Settings): string | null {
  const name = d.name.trim();
  if (!name) return "Укажите название шаблона переработки";
  const store = (id: string) => settings.stores.some((s) => String(s.externalId) === id);
  if (!store(d.from) || !store(d.to)) return `«${name}»: выберите склады`;
  if (d.from === d.to) return `«${name}»: выберите разные склады`;
  if (d.rows.length === 0) return `«${name}»: добавьте хотя бы одну категорию`;
  if (d.rows.some((r) => !r.category || !settings.products.some((p) => p.id === r.productId)))
    return `«${name}»: выберите категорию и позицию в каждой строке`;
  // Результат — сумма категории: в других единицах база такой акт не примет.
  for (const r of d.rows) {
    const units = new Set(settings.products.filter((p) => ruleFor([r], p.name)).map((p) => p.unitName));
    const result = settings.products.find((p) => p.id === r.productId);
    if (units.size > 0 && result && !units.has(result.unitName))
      return `«${name}»: у «${r.category}» и «${result.name}» разные единицы`;
  }
  return null;
}

/**
 * «Акты переработки» в карточке заведения: шаблоны «склад откуда → склад куда» и во что
 * превращается каждая категория. Данные грузит сервер; сохраняет общая полоса карточки.
 */
export function ProcessingSettings({ venueId, canEdit }: { venueId: string; canEdit: boolean }) {
  const [data, setData] = useState<Settings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [saving, setSaving] = useState(false);

  const apply = (next: Settings) => {
    setData(next);
    setDrafts(toDrafts(next.templates));
  };
  const load = useCallback(() => {
    setLoadError(null);
    loadProcessingSettings(venueId)
      .then((r) => apply(unwrapAction(r)))
      .catch((e: unknown) => setLoadError(e instanceof Error ? e.message : "Не удалось загрузить шаблоны переработки"));
  }, [venueId]);
  useEffect(load, [load]);

  const stores = (data?.stores ?? []).map((s) => ({ value: String(s.externalId), label: s.title }));
  const categories = useMemo(
    () =>
      (data?.categories ?? []).map((c) => ({
        value: c.name,
        label: c.name,
        hint: countRu(c.count, "позиция", "позиции", "позиций"),
      })),
    [data],
  );
  const products = useMemo(
    () => (data?.products ?? []).map((p) => ({ value: p.id, label: p.name, hint: p.unitName ?? undefined })),
    [data],
  );

  const dirty = !!data && canEdit && JSON.stringify(toTemplates(drafts)) !== JSON.stringify(data.templates);
  const issue = data ? (drafts.map((d) => draftIssue(d, data)).find((x) => x !== null) ?? null) : null;
  const saveBar = useSaveSection({
    dirty,
    saving,
    blocked: dirty ? issue : null,
    reset: () => data && apply(data),
    save: async () => {
      if (issue) return false;
      setSaving(true);
      try {
        apply(unwrapAction(await saveProcessingSettings(venueId, toTemplates(drafts))));
        toast.success("Шаблоны переработки сохранены");
        return true;
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Не удалось сохранить шаблоны переработки");
        return false;
      } finally {
        setSaving(false);
      }
    },
  });

  const patch = (id: string, change: Partial<Draft>) =>
    setDrafts((prev) => prev.map((d) => (d.id === id ? { ...d, ...change } : d)));
  const patchRow = (d: Draft, key: string, change: Partial<Row>) =>
    patch(d.id, { rows: d.rows.map((r) => (r.key === key ? { ...r, ...change } : r)) });
  /** Склад в архиве остаётся видимым: иначе непонятно, почему шаблон не сохраняется. */
  const storeOptions = (value: string) => [
    ...(value && data && !stores.some((s) => s.value === value) ? [{ value, label: "(недоступно)" }] : []),
    ...stores,
  ];

  return (
    <ProfileSection
      title="Акты переработки"
      description="Откуда и куда перекладывают товар и во что он превращается на новом складе"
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
        <fieldset disabled={!canEdit} className="flex min-w-0 flex-col gap-4">
          {drafts.length === 0 && (
            <p className="text-sm text-muted-foreground">
              Шаблонов пока нет: без них форма переработки не откроется
            </p>
          )}
          {drafts.map((d) => (
            <div key={d.id} className="flex min-w-0 flex-col gap-4 rounded-[10px] border p-4">
              <div className="flex items-end gap-2">
                <div className="min-w-0 flex-1">
                  <Field id={`processing-name-${d.id}`} label="Название шаблона">
                    {(control) => (
                      <Input
                        {...control}
                        value={d.name}
                        maxLength={80}
                        placeholder="Табак: Сейф → Зал"
                        onChange={(e) => patch(d.id, { name: e.target.value })}
                      />
                    )}
                  </Field>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="touch-target text-muted-foreground hover:text-destructive"
                  aria-label={`Убрать шаблон: ${d.name || "без названия"}`}
                  data-tip="Убрать шаблон"
                  onClick={() => setDrafts((prev) => prev.filter((x) => x.id !== d.id))}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field id={`processing-from-${d.id}`} label="Со склада">
                  {(control) => (
                    <OptionSelect
                      id={control.id}
                      aria-label="Со склада"
                      value={d.from}
                      onValueChange={(v) => patch(d.id, { from: v })}
                      placeholder="Склад"
                      options={storeOptions(d.from)}
                    />
                  )}
                </Field>
                <Field id={`processing-to-${d.id}`} label="На склад">
                  {(control) => (
                    <OptionSelect
                      id={control.id}
                      aria-label="На склад"
                      value={d.to}
                      onValueChange={(v) => patch(d.id, { to: v })}
                      placeholder="Склад"
                      options={storeOptions(d.to)}
                    />
                  )}
                </Field>
              </div>
              <div className="flex min-w-0 flex-col gap-3">
                <div>
                  <Label>Категории и результат</Label>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Категория — начало названия до «/»: у «Стандарт / Sebero / Vanilla» это «Стандарт»
                  </p>
                </div>
                {d.rows.map((r) => (
                  <div
                    key={r.key}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b pb-3 last-of-type:border-0 last-of-type:pb-0 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] sm:border-0 sm:pb-0"
                  >
                    <Combobox
                      ariaLabel="Категория"
                      value={r.category || null}
                      onChange={(v) => patchRow(d, r.key, { category: v ?? "" })}
                      placeholder="Категория"
                      searchPlaceholder="Найти категорию"
                      disabled={!canEdit}
                      options={[
                        ...(r.category && !categories.some((c) => c.value === r.category)
                          ? [{ value: r.category, label: r.category, hint: "позиций нет" }]
                          : []),
                        ...categories.map((c) => ({
                          ...c,
                          disabled: d.rows.some((x) => x.key !== r.key && x.category === c.value),
                        })),
                      ]}
                    />
                    <ArrowRight className="size-4 shrink-0 text-muted-foreground max-sm:hidden" aria-hidden />
                    <div className="min-w-0 max-sm:col-start-1">
                      <Combobox
                        ariaLabel="Что получится"
                        value={r.productId || null}
                        onChange={(v) => patchRow(d, r.key, { productId: v ?? "" })}
                        placeholder="Что получится"
                        searchPlaceholder="Найти позицию"
                        disabled={!canEdit}
                        options={products}
                      />
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="touch-target text-muted-foreground hover:text-destructive max-sm:col-start-2 max-sm:row-start-1"
                      aria-label={`Убрать категорию${r.category ? `: ${r.category}` : ""}`}
                      data-tip="Убрать категорию"
                      onClick={() => patch(d.id, { rows: d.rows.filter((x) => x.key !== r.key) })}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                ))}
                <div>
                  <Button type="button" variant="outline" size="sm" onClick={() => patch(d.id, { rows: [...d.rows, emptyRow()] })}>
                    <Plus className="size-4" />
                    Добавить категорию
                  </Button>
                </div>
              </div>
            </div>
          ))}
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDrafts((prev) => [...prev, { id: randomUuid(), name: "", from: "", to: "", rows: [emptyRow()] }])}
            >
              <Plus className="size-4" />
              Добавить шаблон
            </Button>
          </div>
        </fieldset>
      )}
    </ProfileSection>
  );
}
