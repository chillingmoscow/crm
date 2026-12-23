"use client";
import { DisciplineSettings } from "./discipline-settings";
import { AutomationSettings } from "./automation-settings";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { OptionSelect } from "@/components/ui/option-select";
import { ProfileSection } from "@/components/shared/profile-section";
import { SettingsEditDrawer, SettingsList, SettingsRow, SettingsRowsSkeleton } from "@/components/shared/settings-list";
import { countRu } from "@/lib/format/plural";
import { PayrollExperiencePolicy } from "./payroll-experience-policy";
import type { PayrollData } from "@/lib/payroll/types";
import { loadPayrollRules, payrollCommand } from "../actions";
import { unwrapAction } from "@/lib/actions/result";
import { selectClass } from "./select-class";
import { PayrollSetup } from "./payroll-setup";
import { PayrollInitialData } from "./payroll-initial-data";
import { PayoutScheduleSettings } from "./payout-settings";
import { Input } from "@/components/ui/input";
import {
  officialMonthOptions,
  sameOfficialForm,
  validateOfficialForm,
  type OfficialSettingsForm,
} from "@/lib/payroll/official-settings";

/** Значения формы «Выдача чаевых и финансы» — для сравнения с сохранёнными. */
type TipForm = {
  comments: string;
  category: string;
  salaryCategory: string;
  cashAccounts: Record<string, string>;
};
const tipForm = (d: PayrollData): TipForm => ({
  comments: d.settings?.tip_comments.join("\n") ?? "чаевые",
  category: d.settings?.tip_category_id ?? "",
  salaryCategory: d.settings?.salary_category_id ?? "",
  cashAccounts: d.settings?.cashbox_accounts ?? {},
});
/** Пустой счёт кассы не сохраняется — и не считается изменением. */
const sameTipForm = (a: TipForm, b: TipForm) => {
  const accounts = (v: Record<string, string>) =>
    JSON.stringify(
      Object.entries(v)
        .filter(([, id]) => id)
        .sort(([x], [y]) => x.localeCompare(y)),
    );
  return (
    a.comments.trim() === b.comments.trim() &&
    a.category === b.category &&
    a.salaryCategory === b.salaryCategory &&
    accounts(a.cashAccounts) === accounts(b.cashAccounts)
  );
};

/**
 * Настройки оплаты труда заведения (вкладка «Оплата труда» карточки
 * заведения и `/org/venues/[id]/payroll`): списки строк «название, текущее
 * значение, Изменить» (DS «Список настроек»). Каждая правка — в своей боковой
 * панели и сохраняется её кнопкой, общей полосы у экрана нет.
 */
export function PayrollSettings({ venueId }: { venueId: string }) {
  const [data, setData] = useState<PayrollData | null>(null),
    [error, setError] = useState("");
  const reload = useCallback(async () => {
    const d = unwrapAction(await loadPayrollRules());
    if (d.venueId !== venueId)
      throw new Error(
        "Выберите это заведение в переключателе, чтобы изменить его условия оплаты",
      );
    if (!d.permissions.includes("payroll.configure"))
      throw new Error("Нет доступа к настройке оплаты труда");
    setData(d);
  }, [venueId]);
  useEffect(() => {
    void reload().catch((e) => setError(e.message));
  }, [reload]); // scoped server loader protects other venues
  if (error)
    return (
      <ProfileSection title="Оплата труда">
        <p className="text-sm text-muted-foreground">{error}</p>
      </ProfileSection>
    );
  if (!data)
    return (
      <ProfileSection title="Оплата должностей">
        <SettingsList>
          <SettingsRowsSkeleton rows={4} label="Загружаем условия оплаты" />
        </SettingsList>
      </ProfileSection>
    );
  const roles = (data.roles ?? []).filter((r) =>
    data.models.some(
      (m) => m.role_id === r.id && m.is_role_default && !m.archived,
    ),
  );
  // Модель, названная как должность, второй раз не пишем.
  const modelNames = (roleId: string, roleName: string) =>
    data.models
      .filter((m) => m.role_id === roleId && m.is_role_default && !m.archived && m.name !== roleName)
      .map((m) => m.name)
      .join(", ") || undefined;
  return (
    <div className="w-full space-y-5">
      {!data.settings && <PayrollSetup data={data} onChange={reload} />}
      <ProfileSection
        title="Оплата должностей"
        description="Ставки, проценты и надбавки задаются в карточке должности."
      >
        <SettingsList>
          {roles.map((r) => (
            <SettingsRow
              key={r.id}
              title={r.name}
              value={modelNames(r.id, r.name)}
              action="Открыть"
              href={`/people/roles/${r.id}?tab=compensation`}
            />
          ))}
          {!roles.length && <SettingsRow title="Должности" value="Оплата пока не задана ни для одной должности" />}
          <PayrollExperiencePolicy settings={data.settings} onChange={reload} />
          {data.settings && <PayrollSetup data={data} onChange={reload} />}
        </SettingsList>
      </ProfileSection>
      <DisciplineSettings />
      <AutomationSettings key={venueId} venueId={venueId} />
      <ProfileSection title="Выплаты" description="Когда и откуда выдаём, и как записываем в финансы.">
        <SettingsList>
          <PayoutScheduleSettings data={data} onSaved={reload} />
          <TipSettings data={data} onSaved={reload} />
          <OfficialSalarySettings data={data} onSaved={reload} />
          <PayrollInitialData venueId={venueId} />
        </SettingsList>
      </ProfileSection>
    </div>
  );
}

function TipSettings({
  data,
  onSaved,
}: {
  data: PayrollData;
  onSaved: () => Promise<void>;
}) {
  const saved = tipForm(data);
  const [form, setForm] = useState<TipForm>(saved);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // Свежие данные после сохранения — новая точка отсчёта для изменений.
  const savedKey = JSON.stringify(saved);
  useEffect(() => {
    setForm(JSON.parse(savedKey) as TipForm);
  }, [savedKey]);
  const canPay =
    data.permissions.includes("payroll.pay") &&
    data.permissions.includes("finance.create_transaction");
  const dirty = canPay && !sameTipForm(form, saved);
  const blocked =
    !form.category || !form.salaryCategory
      ? "Выберите статьи чаевых и зарплаты"
      : null;
  const set = (patch: Partial<TipForm>) =>
    setForm((current) => ({ ...current, ...patch }));
  const save = async () => {
    if (!canPay || blocked) return false;
    setBusy(true);
    try {
      unwrapAction(await payrollCommand("settings", {
        tip_comments: form.comments
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
        tip_category_id: form.category,
        salary_category_id: form.salaryCategory,
        cashbox_accounts: Object.fromEntries(
          Object.entries(form.cashAccounts).filter(([, value]) => value),
        ),
      }));
      await onSaved();
      toast.success("Настройки сохранены");
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось сохранить");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const cashboxes = [
    ...new Set([
      ...data.cashbox.map((c) => String(c.kkm_id)),
      ...Object.keys(form.cashAccounts),
    ]),
  ];
  const disabled = !canPay || busy;
  const categoryName = (id: string) => data.categories.find((c) => c.id === id)?.name;
  const linked = Object.values(saved.cashAccounts).filter(Boolean).length;
  const tipCategory = categoryName(saved.category);
  const salaryCategory = categoryName(saved.salaryCategory);
  return (
    <>
      <SettingsRow
        title="Чаевые и статьи расходов"
        value={[
          tipCategory && salaryCategory
            ? `Чаевые — «${tipCategory}», зарплата — «${salaryCategory}»`
            : "Статьи чаевых и зарплаты не выбраны",
          linked ? `Счёт выдачи указан для ${countRu(linked, "кассы", "касс", "касс")}` : "Счета касс не указаны",
        ]}
        action={canPay ? "Изменить" : "Открыть"}
        onAction={() => setOpen(true)}
      />
      <SettingsEditDrawer
        open={open}
        onClose={() => setOpen(false)}
        title="Чаевые и статьи расходов"
        description="Выдачу чаевых узнаём по точному совпадению комментария инкассации. Операции складываем за рабочий день, разницу до 100 ₽ включительно считаем округлением."
        dirty={dirty}
        saving={busy}
        blocked={blocked}
        readOnly={!canPay}
        onSave={save}
        onReset={() => setForm(saved)}
      >
        {!canPay && (
          <p className="text-[13px] text-muted-foreground">
            Менять эти настройки могут те, у кого есть права на выплаты и
            операции в финансах.
          </p>
        )}
        <div className="space-y-2">
          <Label htmlFor="tip-comments">Комментарии · один на строку</Label>
          <Textarea
            id="tip-comments"
            className="min-h-20"
            value={form.comments}
            disabled={disabled}
            onChange={(e) => set({ comments: e.target.value })}
          />
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          {cashboxes.map((id) => (
            <div className="space-y-2" key={id}>
              <Label htmlFor={`tip-bank-${id}`}>Касса {id} · счёт выдачи</Label>
              <OptionSelect
                id={`tip-bank-${id}`}
                className={selectClass}
                value={form.cashAccounts[id] ?? ""}
                disabled={disabled}
                onValueChange={(v) =>
                  set({ cashAccounts: { ...form.cashAccounts, [id]: v } })
                }
                placeholder="Не настроен"
                options={[
                  { value: "", label: "Не настроен" },
                  ...data.banks.map((b) => ({ value: b.id, label: b.name })),
                ]}
              />
            </div>
          ))}
          {!cashboxes.length && (
            <p className="text-sm text-muted-foreground md:col-span-2">
              Кассы появятся после загрузки инкассаций Quick Resto.
            </p>
          )}
          <div className="space-y-2">
            <Label htmlFor="tip-category">Статья чаевых</Label>
            <OptionSelect
              id="tip-category"
              className={selectClass}
              value={form.category}
              disabled={disabled}
              onValueChange={(category) => set({ category })}
              placeholder="Выберите статью"
              options={[
                { value: "", label: "Выберите статью" },
                ...data.categories.map((c) => ({ value: c.id, label: c.name })),
              ]}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="salary-category">Статья зарплаты</Label>
            <OptionSelect
              id="salary-category"
              className={selectClass}
              value={form.salaryCategory}
              disabled={disabled}
              onValueChange={(salaryCategory) => set({ salaryCategory })}
              placeholder="Выберите статью"
              options={[
                { value: "", label: "Выберите статью" },
                ...data.categories.map((c) => ({ value: c.id, label: c.name })),
              ]}
            />
          </div>
        </div>
      </SettingsEditDrawer>
    </>
  );
}

const officialForm = (d: PayrollData): OfficialSettingsForm => ({
  from: d.settings?.official_from ?? "",
  payDay: String(d.settings?.official_pay_day ?? 5),
  bankId: d.settings?.official_bank_account_id ?? "",
});

function OfficialSalarySettings({
  data,
  onSaved,
}: {
  data: PayrollData;
  onSaved: () => Promise<void>;
}) {
  const saved = officialForm(data);
  const [form, setForm] = useState<OfficialSettingsForm>(saved);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const savedKey = JSON.stringify(saved);
  useEffect(() => {
    setForm(JSON.parse(savedKey) as OfficialSettingsForm);
  }, [savedKey]);
  const canPay =
    data.permissions.includes("payroll.pay") &&
    data.permissions.includes("finance.create_transaction");
  const startsOn = data.settings?.starts_on ?? "";
  const checking = data.banks.filter((b) => b.type === "checking");
  const dirty = canPay && !sameOfficialForm(form, saved);
  const blocked = validateOfficialForm(
    form,
    startsOn,
    // Сохранённый счёт, который больше не расчётный, остаётся допустимым значением формы только без правок.
    checking.map((b) => b.id),
  );
  const set = (patch: Partial<OfficialSettingsForm>) =>
    setForm((current) => ({ ...current, ...patch }));
  const save = async () => {
    if (!canPay || blocked) return false;
    setBusy(true);
    try {
      unwrapAction(
        await payrollCommand("settings", {
          official_from: form.from || null,
          official_pay_day: Number(form.payDay),
          official_bank_account_id: form.bankId || null,
        }),
      );
      await onSaved();
      toast.success("Настройки сохранены");
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось сохранить");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const disabled = !canPay || busy;
  const today = new Date().toISOString().slice(0, 10);
  const bankName = data.banks.find((b) => b.id === saved.bankId)?.name;
  return (
    <>
      <SettingsRow
        title="Официальная зарплата"
        on={Boolean(saved.from)}
        value={
          saved.from
            ? [
                `${saved.payDay}-го числа за прошлый месяц, с ${saved.from.slice(5, 7)}.${saved.from.slice(0, 4)}`,
                bankName ? `Записываем на счёт «${bankName}»` : "Счёт не выбран, выплаты не записываются",
              ]
            : "Официальную часть отмечаете сами"
        }
        action={canPay ? "Изменить" : "Открыть"}
        onAction={() => setOpen(true)}
      />
      <SettingsEditDrawer
        open={open}
        onClose={() => setOpen(false)}
        title="Официальная зарплата"
        description="В указанный день приложение само проводит официальную часть за прошлый месяц сотрудникам, оформленным официально: сумма на руки уходит с расчётного счёта и записывается в финансы."
        dirty={dirty}
        saving={busy}
        blocked={blocked}
        readOnly={!canPay}
        onSave={save}
        onReset={() => setForm(saved)}
      >
        {!canPay && (
          <p className="text-[13px] text-muted-foreground">
            Менять эти настройки могут те, у кого есть права на выплаты и
            операции в финансах.
          </p>
        )}
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="official-from">Учитывать с месяца</Label>
            <OptionSelect
              id="official-from"
              className={selectClass}
              value={form.from}
              disabled={disabled}
              onValueChange={(from) => set({ from })}
              placeholder="Не проводить автоматически"
              options={officialMonthOptions(startsOn || today, saved.from, today)}
            />
            <p className="text-[13px] text-muted-foreground">
              За более ранние месяцы выплаты автоматически не создаются.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="official-pay-day">День проведения</Label>
            <Input
              id="official-pay-day"
              type="number"
              inputMode="numeric"
              min={1}
              max={28}
              value={form.payDay}
              disabled={disabled}
              onChange={(e) => set({ payDay: e.target.value })}
            />
            <p className="text-[13px] text-muted-foreground">
              Число от 1 до 28. Выплата проводится этим числом следующего месяца.
            </p>
          </div>
          <div className="space-y-2 md:col-span-2">
            <Label htmlFor="official-bank">Счёт для автоматической записи</Label>
            <OptionSelect
              id="official-bank"
              className={selectClass}
              value={form.bankId}
              disabled={disabled}
              onValueChange={(bankId) => set({ bankId })}
              placeholder="Не выбран"
              options={[
                { value: "", label: "Не выбран" },
                ...checking.map((b) => ({ value: b.id, label: b.name })),
              ]}
            />
            <p className="text-[13px] text-muted-foreground">
              Деньги этот счёт не отправляет: он нужен, чтобы записать официальную выплату в финансы. Если в каком-то
              месяце платили с другого счёта, отметьте выплаты в «Выплатах» и нажмите «Сменить счёт». Пока счёт не
              выбран, выплаты не записываются, а в «На разбор» появляется напоминание.
            </p>
          </div>
        </div>
      </SettingsEditDrawer>
    </>
  );
}
