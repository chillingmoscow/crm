"use client";

import { useState } from "react";
import { toast } from "sonner";

import { ProfileSection } from "@/components/shared/profile-section";
import { SettingsEditDrawer, SettingsList, SettingsRow } from "@/components/shared/settings-list";
import { Field } from "@/components/ui/field";
import { OptionSelect } from "@/components/ui/option-select";
import { Switch } from "@/components/ui/switch";
import { unwrapAction } from "@/lib/actions/result";
import { AMOUNT_ROUNDING_OPTIONS, type AmountRoundingScale } from "@/lib/format/amount";
import { TIMEZONE_OPTIONS, timezoneLabel } from "@/lib/org/venue-labels";
import { roundingSummary } from "@/lib/settings/general-summary";
import { updateGeneralSettings } from "../actions";

export type GeneralSettingsValues = {
  amountRoundingScale: AmountRoundingScale;
  timezone: string;
  aiSuggestions: boolean;
};

const ROUNDING_OPTIONS = AMOUNT_ROUNDING_OPTIONS.map((option) => ({
  value: String(option.value),
  label: `${option.label} (${option.description})`,
}));

/** Общие настройки аккаунта: список строк, правка по одной в боковой панели. */
export function GeneralSettings({ values }: { values: GeneralSettingsValues }) {
  const [editing, setEditing] = useState<keyof GeneralSettingsValues | null>(null);
  const [draft, setDraft] = useState(values);
  const [saving, setSaving] = useState(false);

  const edit = (key: keyof GeneralSettingsValues) => {
    setDraft(values);
    setEditing(key);
  };

  // Панель меняет одну настройку, поэтому и отправляет только её: чужая
  // правка соседней не откатится.
  const drawer = (key: keyof GeneralSettingsValues) => ({
    open: editing === key,
    onClose: () => setEditing(null),
    dirty: draft[key] !== values[key],
    saving,
    onReset: () => setDraft(values),
    onSave: async () => {
      setSaving(true);
      try {
        unwrapAction(await updateGeneralSettings({ [key]: draft[key] }));
        toast.success("Настройки сохранены");
        return true;
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Не удалось сохранить настройки");
        return false;
      } finally {
        setSaving(false);
      }
    },
  });

  const timezones = TIMEZONE_OPTIONS.some((o) => o.value === values.timezone)
    ? TIMEZONE_OPTIONS
    : [...TIMEZONE_OPTIONS, { value: values.timezone, label: values.timezone }];

  return (
    <>
      <ProfileSection title="Деньги и время" description="Действуют во всех заведениях аккаунта">
        <SettingsList>
          <SettingsRow
            title="Округление сумм"
            value={roundingSummary(values.amountRoundingScale)}
            onAction={() => edit("amountRoundingScale")}
          />
          <SettingsRow
            title="Часовой пояс"
            value={timezoneLabel(values.timezone)}
            onAction={() => edit("timezone")}
          />
        </SettingsList>
      </ProfileSection>
      <ProfileSection title="Инвентаризация">
        <SettingsList>
          <SettingsRow
            title="Подсказки пересорта"
            on={values.aiSuggestions}
            value={
              values.aiSuggestions
                ? "Искусственный интеллект предлагает пары для пересорта, решение за человеком"
                : "Пары для пересорта подбирают вручную"
            }
            onAction={() => edit("aiSuggestions")}
          />
        </SettingsList>
      </ProfileSection>

      <SettingsEditDrawer title="Округление сумм" {...drawer("amountRoundingScale")}>
        <Field
          id="amount-rounding"
          label="Показывать суммы"
          hint="Действует на суммы в финансах, себестоимость и итоги инвентаризации. У целых сумм дробной части нет."
        >
          {(control) => (
            <OptionSelect
              {...control}
              value={String(draft.amountRoundingScale)}
              onValueChange={(value) =>
                setDraft((d) => ({ ...d, amountRoundingScale: Number(value) as AmountRoundingScale }))
              }
              options={ROUNDING_OPTIONS}
              className="w-full"
            />
          )}
        </Field>
      </SettingsEditDrawer>

      <SettingsEditDrawer title="Часовой пояс" {...drawer("timezone")}>
        <Field
          id="account-timezone"
          label="Часовой пояс аккаунта"
          hint="По нему кончается день в финансах: «Сегодня», месяц и любой период считаются одинаково во всех заведениях."
        >
          {(control) => (
            <OptionSelect
              {...control}
              value={draft.timezone}
              onValueChange={(timezone) => setDraft((d) => ({ ...d, timezone }))}
              options={timezones}
              className="w-full"
            />
          )}
        </Field>
      </SettingsEditDrawer>

      <SettingsEditDrawer title="Подсказки пересорта" {...drawer("aiSuggestions")}>
        <div className="flex items-start justify-between gap-4">
          <label htmlFor="ai-suggestions" className="min-w-0 text-sm font-medium">
            Предлагать пары для пересорта
            <span className="mt-1 block text-[13px] font-normal text-muted-foreground">
              Искусственный интеллект сравнивает излишки и недостачи акта и предлагает, что с чем
              могли перепутать. Сам он ничего не меняет.
            </span>
          </label>
          <Switch
            id="ai-suggestions"
            checked={draft.aiSuggestions}
            onCheckedChange={(aiSuggestions) => setDraft((d) => ({ ...d, aiSuggestions }))}
          />
        </div>
      </SettingsEditDrawer>
    </>
  );
}
