"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { TimePicker } from "@/components/ui/time-picker";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { GuestRules } from "@/lib/guests/types";
import { GuestStatusBadge } from "@/components/crm/guest-status-badge";
import {
  GUEST_STATUS_CODES,
  GUEST_STATUS_RULE_LIMITS,
  defaultGuestStatusRules,
  fullGuestStatusRules,
  guestStatusExplanation,
  guestStatusRuleConflicts,
  guestStatusRuleValid,
  type GuestStatus,
  type GuestStatusRuleKey,
  type GuestStatusRules,
} from "@/lib/guests/status";

type Group = { id: number; title: string; discountPercent: number };

/** Границы чисел в настройках — те же, что проверяет база (292) и `guestRulesSchema`. */
export const GUEST_RULE_LIMITS = {
  intervalMinutes: { min: 15, max: 1440, unit: "мин" },
  leadDays: { min: 1, max: 60, unit: "дн." },
} as const;

/** Ошибка поля или null: пусто, не целое или вне границ. */
export function guestRuleError(
  key: keyof typeof GUEST_RULE_LIMITS,
  value: number,
): string | null {
  const { min, max } = GUEST_RULE_LIMITS[key];
  if (!Number.isInteger(value) || value < min || value > max)
    return `От ${min} до ${max}`;
  return null;
}

/**
 * Целое число без «0» впереди: поле держит набранный текст, наружу отдаёт число (NaN —
 * пусто). Только цифры; `type="number"` не используем — он оставлял «022» и не давал
 * стереть значение.
 */
function IntegerField({
  label,
  value,
  onChange,
  unit,
  hint,
  error,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  unit: string;
  hint?: ReactNode;
  error?: string | null;
}) {
  const [text, setText] = useState(Number.isFinite(value) ? String(value) : "");
  // Значение пришло снаружи (сброс, загрузка настроек) — показать его.
  useEffect(() => {
    setText((t) =>
      Number(t) === value && t !== ""
        ? t
        : Number.isFinite(value)
          ? String(value)
          : "",
    );
  }, [value]);
  return (
    <Field
      label={label}
      hint={error ? undefined : hint}
      error={error ?? undefined}
    >
      {(control) => (
        <div className="relative">
          <Input
            {...control}
            inputMode="numeric"
            autoComplete="off"
            value={text}
            onChange={(e) => {
              const digits = e.target.value
                .replace(/\D/g, "")
                .replace(/^0+(?=\d)/, "")
                .slice(0, 4);
              setText(digits);
              onChange(digits === "" ? NaN : Number(digits));
            }}
            className="pr-14 tabular-nums"
          />
          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
            {unit}
          </span>
        </div>
      )}
    </Field>
  );
}

/** Строка-переключатель: подпись и пояснение слева, переключатель справа. */
function SwitchRow({
  id,
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  description?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 space-y-1">
        <Label
          htmlFor={id}
          className={disabled ? "text-muted-foreground" : undefined}
        >
          {label}
        </Label>
        {description && (
          <p className="text-xs text-muted-foreground">{description}</p>
        )}
      </div>
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        className="mt-0.5 shrink-0"
      />
    </div>
  );
}

function TimeField({
  label,
  hour,
  minute,
  onChange,
}: {
  label: string;
  hour: number;
  minute: number;
  onChange: (h: number, m: number) => void;
}) {
  return (
    <Field label={label}>
      {(control) => (
        <TimePicker
          id={control.id}
          value={`${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`}
          clearable={false}
          onChange={(value) => {
            const [h, m] = value.split(":").map(Number);
            if (Number.isInteger(h) && Number.isInteger(m)) onChange(h, m);
          }}
        />
      )}
    </Field>
  );
}

/**
 * Поля порогов у каждого статуса; у «Не вернулся» и «Активный» своих нет.
 * Известное ограничение: поле принимает только целые, поэтому дробный множитель (база
 * допускает 1–10 с дробью) в форме не набрать, а доля «Ходит реже» в процентах
 * округляется до целого — значение вроде 0,555, записанное в обход формы, при сохранении
 * других полей станет 0,56. Сейчас пороги пишутся только этой формой.
 */
const STATUS_FIELDS: Partial<
  Record<GuestStatus, { key: GuestStatusRuleKey; label: string; unit: string; percent?: boolean }[]>
> = {
  new: [{ key: "newDays", label: "Сколько дней после визита", unit: "дн." }],
  one_time: [{ key: "oneTimeDays", label: "Через сколько дней после визита", unit: "дн." }],
  slowing: [
    { key: "trendDays", label: "Период сравнения", unit: "дн." },
    { key: "trendRatio", label: "Визитов не больше", unit: "%", percent: true },
    { key: "trendMin", label: "Визитов в прошлом периоде, от", unit: "виз." },
  ],
  cooling: [
    { key: "coolingFactor", label: "Во сколько раз дольше обычного", unit: "×" },
    { key: "coolingMinDays", label: "Не меньше, дней", unit: "дн." },
  ],
  lost: [
    { key: "lostFactor", label: "Во сколько раз дольше обычного", unit: "×" },
    { key: "lostMinDays", label: "Не меньше, дней", unit: "дн." },
  ],
  returned: [{ key: "returnedDays", label: "Сколько дней держится", unit: "дн." }],
};

/** Порог статуса: доля «Ходит реже» — в процентах (10–90), остальное — как есть. */
function StatusRuleField({
  field,
  rules,
  conflict,
  onChange,
}: {
  field: { key: GuestStatusRuleKey; label: string; unit: string; percent?: boolean };
  rules: GuestStatusRules;
  /** Порог не согласован с парным (например, «Разовый» не дольше «Нового»). */
  conflict?: string;
  onChange: (key: GuestStatusRuleKey, value: number) => void;
}) {
  const { key, percent } = field;
  const limits = GUEST_STATUS_RULE_LIMITS[key];
  const raw = rules[key];
  const shown = percent && Number.isFinite(raw) ? Math.round(raw * 100) : raw;
  const error = guestStatusRuleValid(key, raw)
    ? null
    : percent
      ? `От ${Math.round(limits.min * 100)} до ${Math.round(limits.max * 100)}`
      : `От ${limits.min} до ${limits.max}`;
  return (
    <IntegerField
      label={field.label}
      unit={field.unit}
      value={shown}
      onChange={(n) => onChange(key, percent && Number.isFinite(n) ? n / 100 : n)}
      error={error ?? conflict ?? null}
    />
  );
}

/** Статусы гостей: у каждого — что он значит при текущих порогах и поля его порогов. */
function GuestStatusRulesSection({
  statuses,
  onChange,
}: {
  statuses: GuestRules["statuses"];
  onChange: (next: GuestStatusRules) => void;
}) {
  // Поля — набранные значения (пустое поле — NaN, с ошибкой); пояснения — действующие.
  const values: GuestStatusRules = { ...defaultGuestStatusRules, ...statuses };
  const effective = fullGuestStatusRules(statuses);
  const conflicts = guestStatusRuleConflicts(values);
  const set = (key: GuestStatusRuleKey, value: number) => onChange({ ...values, [key]: value });
  return (
    <DrawerSection
      title="Статусы гостей"
      description="Статус считается по визитам гостя в этом заведении. «Остывает» и «Пропал» — личные: от обычного перерыва между визитами самого гостя. Статусы пересчитываются в течение дня по мере новых чеков (и не реже раза в сутки), а после сохранения порогов — сразу."
    >
      {GUEST_STATUS_CODES.map((code) => {
        const fields = STATUS_FIELDS[code] ?? [];
        return (
          <div key={code} className="space-y-3">
            <div className="space-y-1.5">
              <GuestStatusBadge status={code} />
              <p className="text-xs text-muted-foreground">
                {guestStatusExplanation(code, effective)}
              </p>
            </div>
            {fields.length > 0 && (
              <div className="grid gap-4 sm:grid-cols-2">
                {fields.map((f) => (
                  <StatusRuleField
                    key={f.key}
                    field={f}
                    rules={values}
                    conflict={conflicts[f.key]}
                    onChange={set}
                  />
                ))}
              </div>
            )}
          </div>
        );
      })}
      {/* Срок после контакта: порог лежит рядом со статусами (решение R3), на статус не влияет. */}
      <div className="space-y-3">
        <div className="space-y-1.5">
          <p className="text-sm font-medium">После контакта</p>
          <p className="text-xs text-muted-foreground">
            Гость, с которым связались, стоит внизу вкладки своего статуса с пометкой столько
            дней или до своего следующего визита — что наступит раньше.
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <StatusRuleField
            field={{ key: "contactSnoozeDays", label: "Внизу вкладки после контакта, дней", unit: "дн." }}
            rules={values}
            onChange={set}
          />
        </div>
      </div>
    </DrawerSection>
  );
}

/** Правила гостей: автообновление, уведомления и пороги статусов. Сохраняет родитель (подвал панели). */
export function GuestRulesForm({
  rules,
  onChange,
  groups,
}: {
  rules: GuestRules;
  onChange: (next: (r: GuestRules) => GuestRules) => void;
  groups: Group[];
}) {
  const set = (patch: Partial<GuestRules>) =>
    onChange((r) => ({ ...r, ...patch }));
  const needsAuto = rules.autoRead
    ? undefined
    : "Нужно «Обновлять автоматически»";
  const birthdayOn = rules.birthdayToday || rules.birthdayUpcoming;
  return (
    <>
      <DrawerSection title="Автообновление">
        <SwitchRow
          id="guest-auto"
          label="Обновлять автоматически"
          description={
            rules.autoRead
              ? "База обновляется из Quick Resto по интервалу, в фоне читаются даты регистрации и чеки клиентов."
              : "Quick Resto в фоне не опрашивается: база обновляется только кнопкой «Обновить базу», чеки клиентов не читаются."
          }
          checked={rules.autoRead}
          onChange={(autoRead) =>
            set({
              autoRead,
              // Уведомления строятся по свежей базе: без автообновления они выключаются.
              ...(!autoRead
                ? {
                    birthdayToday: false,
                    birthdayUpcoming: false,
                    groupTransitions: false,
                  }
                : {}),
            })
          }
        />
        {rules.autoRead && (
          <IntegerField
            label="Интервал"
            unit={GUEST_RULE_LIMITS.intervalMinutes.unit}
            value={rules.intervalMinutes}
            onChange={(intervalMinutes) => set({ intervalMinutes })}
            hint="Через сколько минут после прошлого обновления начинать новое: от 15 до 1440."
            error={guestRuleError("intervalMinutes", rules.intervalMinutes)}
          />
        )}
      </DrawerSection>
      <DrawerSection
        title="Дни рождения"
        description="Напоминания приходят в колокольчик и push-уведомлением на устройства, где они включены."
      >
        <SwitchRow
          id="guest-birthday-today"
          label="В день рождения"
          description={needsAuto}
          checked={rules.birthdayToday}
          disabled={!rules.autoRead}
          onChange={(birthdayToday) => set({ birthdayToday })}
        />
        <SwitchRow
          id="guest-birthday-upcoming"
          label="Заранее"
          description={needsAuto}
          checked={rules.birthdayUpcoming}
          disabled={!rules.autoRead}
          onChange={(birthdayUpcoming) => set({ birthdayUpcoming })}
        />
        {birthdayOn && (
          <div className="grid gap-4 sm:grid-cols-2">
            {rules.birthdayUpcoming && (
              <IntegerField
                label="За сколько дней"
                unit={GUEST_RULE_LIMITS.leadDays.unit}
                value={rules.leadDays}
                onChange={(leadDays) => set({ leadDays })}
                error={guestRuleError("leadDays", rules.leadDays)}
              />
            )}
            <TimeField
              label="Время напоминания"
              hour={rules.birthdayHour}
              minute={rules.birthdayMinute}
              onChange={(birthdayHour, birthdayMinute) =>
                set({ birthdayHour, birthdayMinute })
              }
            />
          </div>
        )}
      </DrawerSection>
      <DrawerSection
        title="Новые гости в группе"
        description="Уведомление, когда гость попадает в выбранную группу Quick Resto. Считаются переходы после включения."
      >
        <SwitchRow
          id="guest-group"
          label="Уведомлять"
          description={needsAuto}
          checked={rules.groupTransitions}
          disabled={!rules.autoRead}
          onChange={(groupTransitions) => set({ groupTransitions })}
        />
        {rules.groupTransitions && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Группа">
              {(control) => (
                <Select
                  value={String(rules.groupId)}
                  onValueChange={(v) => set({ groupId: Number(v) })}
                >
                  <SelectTrigger id={control.id}>
                    <SelectValue placeholder="Группа Quick Resto" />
                  </SelectTrigger>
                  <SelectContent>
                    {groups.map((g) => (
                      <SelectItem key={g.id} value={String(g.id)}>
                        {g.title} · {g.discountPercent}%
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
            <TimeField
              label="Время уведомления"
              hour={rules.groupHour}
              minute={rules.groupMinute}
              onChange={(groupHour, groupMinute) =>
                set({ groupHour, groupMinute })
              }
            />
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Получатели уведомлений — владелец и сотрудники с доступом к гостям.
          Время — по часам заведения.
        </p>
      </DrawerSection>
      <GuestStatusRulesSection
        statuses={rules.statuses}
        onChange={(statuses) => set({ statuses })}
      />
    </>
  );
}
