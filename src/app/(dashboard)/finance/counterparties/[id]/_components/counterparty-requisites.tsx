"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { OptionSelect } from "@/components/ui/option-select";
import { CounterpartyGroupSelect } from "@/components/finance/counterparty-group-select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { AmountInput } from "@/components/finance/amount-input";
import { amountsError, isAmountInvalid } from "@/lib/format/amount-expression";
import { AddressInput } from "@/components/org/address-input";
import { InnInput } from "@/components/org/inn-input";
import { ProfileSection } from "@/components/shared/profile-section";
import { SaveBarSection } from "@/components/shared/save-bar";
import { formatDayMonth } from "@/lib/format/date";
import { syncCounterpartyFromDadata, updateCounterparty } from "@/lib/finance/counterparties";
import { LEGAL_FORM_OPTIONS } from "@/lib/org/legal-entity-labels";
import { WEEKDAYS } from "@/lib/finance/counterparty-contacts";
import { COUNTERPARTY_STATUSES } from "@/lib/finance/counterparty-status";
import type { CounterpartyFormInput, CounterpartyRow } from "@/types/finance";
import type { LegalForm } from "@/types/database";
import { contactsFromJson } from "@/lib/finance/counterparty-contacts";
import { CounterpartyContactsEditor, contactDraftFrom, type ContactDraft } from "./counterparty-contacts-editor";

type FormState = {
  name: string;
  legal_form: LegalForm;
  inn: string;
  kpp: string;
  ogrn: string;
  address: string;
  group_id: string;
  description: string;
  is_supplier: boolean;
  status: string;
  payment_delay_days: string;
  min_order_amount: number | null;
  order_weekdays: number[];
  delivery_weekdays: number[];
  contacts: ContactDraft[];
};

function fromRow(row: CounterpartyRow): FormState {
  return {
    name: row.name,
    legal_form: row.legal_form,
    inn: row.inn ?? "",
    kpp: row.kpp ?? "",
    ogrn: row.ogrn ?? "",
    address: row.address ?? "",
    // "" — без группы (контракт OptionSelect).
    group_id: row.group_id ?? "",
    description: row.description ?? "",
    is_supplier: row.is_supplier,
    status: row.status,
    payment_delay_days: row.payment_delay_days === null ? "" : String(row.payment_delay_days),
    min_order_amount: row.min_order_amount === null ? null : Number(row.min_order_amount),
    order_weekdays: row.order_weekdays ?? [],
    delivery_weekdays: row.delivery_weekdays ?? [],
    contacts: contactsFromJson(row.contacts).map(contactDraftFrom),
  };
}

/** Пустые строки уходят в базу как null; сервер ещё раз чистит пробелы. */
function toPatch(form: FormState): CounterpartyFormInput {
  const text = (value: string) => value.trim() || null;
  return {
    name: form.name.trim(),
    legal_form: form.legal_form,
    inn: text(form.inn),
    kpp: text(form.kpp),
    ogrn: text(form.ogrn),
    address: text(form.address),
    group_id: form.group_id || null,
    description: text(form.description),
    is_supplier: form.is_supplier,
    status: form.status,
    payment_delay_days: form.payment_delay_days.trim() === "" ? null : Number(form.payment_delay_days),
    min_order_amount: isAmountInvalid(form.min_order_amount) ? null : form.min_order_amount,
    order_weekdays: form.order_weekdays,
    delivery_weekdays: form.delivery_weekdays,
    contacts: form.contacts,
  };
}

/** Поле, к которому относится ошибка проверки на сервере: её показываем у поля. */
function errorField(
  error: string | null,
): "inn" | "kpp" | "ogrn" | "contacts" | "payment_delay_days" | "min_order_amount" | null {
  if (!error) return null;
  if (error.startsWith("ИНН") || error.startsWith("Контрагент с ИНН")) return "inn";
  if (error.startsWith("КПП")) return "kpp";
  if (error.startsWith("ОГРН")) return "ogrn";
  if (error.startsWith("Отсрочка")) return "payment_delay_days";
  if (error.startsWith("Минимальный заказ")) return "min_order_amount";
  if (
    error.startsWith("Проверьте адрес почты") ||
    error.startsWith("Telegram") ||
    error.startsWith("Не больше 10 контактов")
  ) {
    return "contacts";
  }
  return null;
}

/** Состояние формы для сравнения «есть ли правки»: без пробелов по краям. */
function snapshot(form: FormState): string {
  return JSON.stringify(form, (_key, value) =>
    // JSON пишет NaN как null: непрочитанная сумма выглядела бы как «ничего не меняли».
    typeof value === "string" ? value.trim() : isAmountInvalid(value) ? "NaN" : value,
  );
}

/**
 * Данные контрагента — правка на месте, сохранение общей полосой карточки.
 * Компонент монтируется заново после сохранения (ключ по `updated_at` у
 * родителя), поэтому исходные значения всегда свежие.
 */
export function CounterpartyRequisites({
  row,
  groups,
  readOnly,
  lockMessage,
  dadataEnabled,
}: {
  row: CounterpartyRow;
  groups: { id: string; name: string }[];
  readOnly: boolean;
  lockMessage: string | null;
  /** DaData настроена: «Обновить по ИНН» и подсказки адресов. */
  dadataEnabled: boolean;
}) {
  const router = useRouter();
  const initial = fromRow(row);
  const [form, setForm] = useState<FormState>(initial);
  const [saving, setSaving] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [syncing, setSyncing] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const dirty = snapshot(form) !== snapshot(initial);
  const nameMissing = !form.name.trim();
  // Скрытое поле (отметку «Поставщик» сняли) сохранение не держит.
  const blocked = nameMissing
    ? "Укажите название контрагента"
    : form.is_supplier
      ? amountsError(form.min_order_amount)
      : null;

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setServerError(null);
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  async function save(): Promise<boolean> {
    if (blocked) return false;
    setSaving(true);
    setServerError(null);
    try {
      const { error } = await updateCounterparty(row.id, toPatch(form));
      if (error) {
        // Ошибка проверки (ИНН, почта) — у полей, а не только во всплывашке.
        setServerError(error);
        toast.error(`Не удалось сохранить: ${error}`);
        return false;
      }
      toast.success("Данные контрагента сохранены");
      startRefresh(() => router.refresh());
      return true;
    } catch {
      toast.error("Не удалось сохранить. Проверьте подключение и повторите");
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function sync() {
    setSyncing(true);
    try {
      const { error } = await syncCounterpartyFromDadata(row.id);
      if (error) {
        toast.error(error);
        return;
      }
      toast.success("Реквизиты обновлены из ЕГРЮЛ");
      startRefresh(() => router.refresh());
    } catch {
      toast.error("Не удалось обновить реквизиты. Проверьте подключение и повторите");
    } finally {
      setSyncing(false);
    }
  }

  // Ошибка условий поставок, когда блок скрыт (отметку сняли), — общей строкой.
  const rawField = errorField(serverError);
  const fieldError =
    !form.is_supplier && (rawField === "payment_delay_days" || rawField === "min_order_amount") ? null : rawField;
  const errorOf = (key: string) => (fieldError === key ? serverError : null);
  const locked = lockMessage ? { tone: "locked" as const, message: lockMessage } : undefined;
  const syncedAt = formatDayMonth(row.dadata_synced_at);
  const text = (
    key: "name" | "kpp" | "ogrn",
    label: string,
    opts: { required?: boolean; placeholder?: string; inputMode?: "numeric" | "email"; maxLength?: number; error?: string | null } = {},
  ) => (
    <Field id={`cp-${key}`} label={label} required={opts.required} error={opts.error ?? errorOf(key)}>
      {(control) => (
        <Input
          {...control}
          value={form[key]}
          onChange={(event) => set(key, event.target.value)}
          disabled={readOnly}
          placeholder={opts.placeholder}
          inputMode={opts.inputMode}
          maxLength={opts.maxLength}
        />
      )}
    </Field>
  );

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!readOnly && dirty && !saving && !blocked) void save();
      }}
    >
      {/* Enter в поле сохраняет форму; видимая кнопка — в полосе. */}
      <button type="submit" tabIndex={-1} aria-hidden className="sr-only" />
      <SaveBarSection
        dirty={!readOnly && dirty}
        saving={saving || refreshing}
        save={save}
        reset={() => {
          setForm(initial);
          setServerError(null);
        }}
        blocked={!readOnly && dirty ? blocked : null}
      />

      {serverError && !fieldError ? (
        <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
          {serverError}
        </div>
      ) : null}

      <ProfileSection
        title="Реквизиты"
        description={syncedAt ? `Сверены с ЕГРЮЛ ${syncedAt}` : undefined}
        locked={locked}
        actions={
          dadataEnabled && !readOnly ? (
            <span
              className="inline-flex"
              data-tip={
                !row.inn
                  ? "Сначала укажите и сохраните ИНН"
                  : dirty
                    ? "Сначала сохраните или отмените изменения"
                    : "Подтянуть название, форму, КПП, ОГРН и адрес из ЕГРЮЛ"
              }
            >
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-2"
                onClick={() => void sync()}
                disabled={syncing || refreshing || dirty || !row.inn}
              >
                <RefreshCw className={syncing ? "size-4 animate-spin" : "size-4"} />
                {syncing ? "Обновляем…" : "Обновить по ИНН"}
              </Button>
            </span>
          ) : undefined
        }
      >
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            {text("name", "Название", {
              required: true,
              placeholder: "ООО «Поставщик»",
              maxLength: 300,
              error: dirty && nameMissing ? "Укажите название контрагента" : null,
            })}
          </div>
          <Field id="cp-legal_form" label="Форма">
            {(control) => (
              <OptionSelect
                {...control}
                value={form.legal_form}
                onValueChange={(value) => set("legal_form", value as LegalForm)}
                options={LEGAL_FORM_OPTIONS}
                disabled={readOnly}
              />
            )}
          </Field>
          <Field id="cp-inn" label="ИНН" error={errorOf("inn")}>
            {(control) => (
              <InnInput
                {...control}
                value={form.inn}
                onChange={(value) => set("inn", value)}
                disabled={readOnly}
                placeholder="10 или 12 цифр"
                hideLookupButton
              />
            )}
          </Field>
          {text("kpp", "КПП", { inputMode: "numeric", maxLength: 9 })}
          {text("ogrn", form.legal_form === "IP" ? "ОГРНИП" : "ОГРН", { inputMode: "numeric", maxLength: 15 })}
          <div className="sm:col-span-2">
            <Field id="cp-address" label="Юридический адрес">
              {(control) => (
                <AddressInput
                  id={control.id}
                  value={form.address}
                  onChange={(value) => set("address", value)}
                  disabled={readOnly}
                  suggestionsEnabled={dadataEnabled}
                />
              )}
            </Field>
          </div>
        </div>
      </ProfileSection>

      <ProfileSection
        title="Контакты"
        description="Менеджер, бухгалтер, экспедитор — с кем и как связываться"
        locked={locked}
      >
        <CounterpartyContactsEditor
          contacts={form.contacts}
          onChange={(contacts) => set("contacts", contacts)}
          readOnly={readOnly}
          error={errorOf("contacts")}
        />
      </ProfileSection>

      <ProfileSection title="Учёт" description="Как контрагент выглядит в списке" locked={locked}>
        <div className="grid gap-4">
          <Field id="cp-group" label="Группа">
            {(control) => (
              <CounterpartyGroupSelect
                {...control}
                value={form.group_id}
                onValueChange={(value) => set("group_id", value)}
                groups={groups}
                canCreate={!readOnly}
                disabled={readOnly}
              />
            )}
          </Field>
          <Field id="cp-status" label="Статус" hint="Основной, запасной или пока не работаем — видно в списке контрагентов">
            {(control) => (
              <OptionSelect
                {...control}
                value={form.status}
                onValueChange={(value) => set("status", value)}
                options={COUNTERPARTY_STATUSES}
                disabled={readOnly}
              />
            )}
          </Field>
          <label htmlFor="cp-supplier" className="flex items-start justify-between gap-4">
            <span className="grid gap-1">
              <span className="text-sm font-medium">Поставщик</span>
              <span className="text-sm text-muted-foreground">
                Ставится сама, когда контрагента добавляют поставщиком к позиции номенклатуры
              </span>
            </span>
            <Switch
              id="cp-supplier"
              checked={form.is_supplier}
              onCheckedChange={(checked) => set("is_supplier", checked)}
              disabled={readOnly}
            />
          </label>
          <Field id="cp-description" label="Заметка">
            {(control) => (
              <Textarea
                {...control}
                rows={3}
                maxLength={2000}
                value={form.description}
                onChange={(event) => set("description", event.target.value)}
                disabled={readOnly}
                placeholder={readOnly ? undefined : "Что поставляет, условия оплаты, особенности работы"}
              />
            )}
          </Field>
        </div>
      </ProfileSection>

      {form.is_supplier ? (
        <ProfileSection
          title="Условия поставок"
          description="Необязательно: чтобы не держать в голове, когда заказывать и сколько"
          locked={locked}
        >
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <Field id="cp-payment-delay" label="Отсрочка платежа, дней" error={errorOf("payment_delay_days")}>
              {(control) => (
                <Input
                  {...control}
                  value={form.payment_delay_days}
                  onChange={(event) => set("payment_delay_days", event.target.value.replace(/\D/g, "").slice(0, 3))}
                  inputMode="numeric"
                  placeholder="0"
                  disabled={readOnly}
                />
              )}
            </Field>
            <Field id="cp-min-order" label="Минимальный заказ, ₽" error={errorOf("min_order_amount")}>
              {(control) => (
                <AmountInput
                  {...control}
                  value={form.min_order_amount}
                  onChange={(value) => set("min_order_amount", value)}
                  disabled={readOnly}
                />
              )}
            </Field>
            <WeekdayField
              label="Дни заказа"
              value={form.order_weekdays}
              onChange={(days) => set("order_weekdays", days)}
              disabled={readOnly}
            />
            <WeekdayField
              label="Дни доставки"
              value={form.delivery_weekdays}
              onChange={(days) => set("delivery_weekdays", days)}
              disabled={readOnly}
            />
          </div>
        </ProfileSection>
      ) : null}
    </form>
  );
}

function WeekdayField({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: number[];
  onChange: (days: number[]) => void;
  disabled: boolean;
}) {
  const toggle = (day: number) =>
    onChange(value.includes(day) ? value.filter((d) => d !== day) : [...value, day].sort((a, b) => a - b));
  return (
    <div className="grid gap-2" role="group" aria-label={label}>
      <span className="text-sm font-medium">{label}</span>
      <div className="flex flex-wrap gap-1">
        {WEEKDAYS.map((day) => {
          const on = value.includes(day.value);
          return (
            <Button
              key={day.value}
              type="button"
              size="sm"
              variant={on ? "default" : "outline"}
              aria-pressed={on}
              disabled={disabled}
              onClick={() => toggle(day.value)}
              className="touch-target h-8 min-w-9 px-2 text-xs"
            >
              {day.short}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
