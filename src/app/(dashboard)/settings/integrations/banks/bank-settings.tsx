"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CalendarDays, KeyRound, Loader2, MoreHorizontal, Pause, Play, Plus, RefreshCcw, TableProperties, Unplug, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { Field } from "@/components/ui/field";
import { fileLabelFocusClass } from "@/components/ui/field-styles";
import { Input } from "@/components/ui/input";
import { OptionSelect } from "@/components/ui/option-select";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { useDiscardGuard } from "@/components/shared/discard-changes-dialog";
import { LocalDateTime } from "@/components/shared/local-date-time";
import { Money } from "@/components/shared/money";
import { SegmentSwitch } from "@/components/shared/segment-switch";
import { actionErrorMessage, unwrapAction } from "@/lib/actions/result";
import { deploySafe, useDeployDraft, useRestoredDraft } from "@/lib/deploy/client";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import { formatDateFull } from "@/lib/format/date";
import { BANK_NAMES } from "@/lib/integrations/banks/health";
import { moscowDay } from "@/lib/integrations/banks/normalize";
import type { BankConnectionItem } from "@/lib/integrations/banks/data";
import type { BankAccountOption, BankProvider } from "@/lib/integrations/banks/types";
import { cn } from "@/lib/utils";
import { IntegrationFacts, IntegrationLayout, IntegrationNotice, IntegrationSection, IntegrationStatus, IntegrationWarning } from "../_components/integration-layout";
import { changeBankStart as startRaw, checkBankConnection as checkRaw, disconnectBank as disconnectRaw, pauseBankConnection as pauseRaw, readBankPage, saveBankConnection as saveRaw } from "./actions";

const saveBankConnection = deploySafe(saveRaw);
const checkBankConnection = deploySafe(checkRaw);
const pauseBankConnection = deploySafe(pauseRaw);
const changeBankStart = deploySafe(startRaw);
const disconnectBank = deploySafe(disconnectRaw);

type PageData = { accounts: BankAccountOption[]; connections: BankConnectionItem[]; ready: boolean };
/** Только несекретные поля: ключи в черновик выкатки не попадают. */
type Form = { provider: BankProvider; accountId: string; from: string };
type Secrets = { token: string; clientId: string; clientSecret: string; refreshToken: string; passphrase: string; certificate: File | null };

const DRAFT = "integrations.banks";
const NO_SECRETS: Secrets = { token: "", clientId: "", clientSecret: "", refreshToken: "", passphrase: "", certificate: null };

export function BankSettings({ initial }: { initial: PageData }) {
  const [data, setData] = useState(initial);
  const [form, setForm] = useState<Form | null>(null), [secrets, setSecrets] = useState(NO_SECRETS);
  const [touched, setTouched] = useState(false), [restoredNote, setRestoredNote] = useState(false);
  const [saving, setSaving] = useState(false), [error, setError] = useState("");
  const [checking, setChecking] = useState<string | null>(null);
  const [pausing, setPausing] = useState<BankConnectionItem | null>(null), [pauseBusy, setPauseBusy] = useState(false), [pauseError, setPauseError] = useState("");
  const [starting, setStarting] = useState<{ c: BankConnectionItem; from: string } | null>(null), [startBusy, setStartBusy] = useState(false), [startError, setStartError] = useState("");
  const [removing, setRemoving] = useState<BankConnectionItem | null>(null), [removeBusy, setRemoveBusy] = useState(false), [removeError, setRemoveError] = useState("");
  const { guard, dialog } = useDiscardGuard(touched);
  // Форма Сбера длиннее экрана: без прокрутки ошибка осталась бы ниже видимой части.
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (error) errorRef.current?.scrollIntoView({ block: "nearest" }); }, [error]);

  const editing = form ? data.connections.find(c => c.bank_account_id === form.accountId) ?? null : null;
  const free = data.accounts.filter(a => !data.connections.some(c => c.bank_account_id === a.id));
  const otherSber = data.connections.some(c => c.provider === "sber" && c.bank_account_id !== form?.accountId);
  const accountOf = (id: string) => data.accounts.find(a => a.id === id);
  const accountLabel = (id: string) => { const a = accountOf(id); return a ? `${a.name}, счёт\u00a0•${a.last4}` : "Счёт недоступен"; };

  useDeployDraft(DRAFT, !!form, form);
  const [restored, dropRestored] = useRestoredDraft<Partial<Form>>(DRAFT);
  useEffect(() => {
    if (!restored) return;
    dropRestored();
    if (typeof restored.accountId !== "string") return;
    setForm({
      provider: restored.provider === "sber" ? "sber" : "tbank", accountId: accountOf(restored.accountId) ? restored.accountId : "",
      from: typeof restored.from === "string" ? restored.from : moscowDay(),
    });
    setSecrets(NO_SECRETS); setTouched(false); setError(""); setRestoredNote(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restored, dropRestored]);

  const refresh = async () => { try { setData(unwrapAction(await readBankPage())); } catch { /* останется прежнее состояние */ } };
  const open = (c?: BankConnectionItem) => {
    setForm({ provider: c?.provider ?? "tbank", accountId: c?.bank_account_id ?? (free.length === 1 ? free[0].id : ""), from: c?.sync_from ?? `${moscowDay().slice(0, 7)}-01` });
    setSecrets(NO_SECRETS); setTouched(false); setError(""); setRestoredNote(false);
  };
  const close = () => { setForm(null); setSecrets(NO_SECRETS); setTouched(false); };
  const change = (patch: Partial<Form>) => { setForm(f => f && { ...f, ...patch }); setTouched(true); setError(""); };
  const secret = (patch: Partial<Secrets>) => { setSecrets(v => ({ ...v, ...patch })); setTouched(true); setError(""); };

  const check = async (id: string) => {
    setChecking(id);
    try {
      const r = unwrapAction(await checkBankConnection(id));
      if (r.error) toast.error(r.error); else toast.success("Банк ответил, выписка загружается");
    } catch (e) {
      toast.error(actionErrorMessage(e, "Не удалось проверить подключение"));
    } finally {
      await refresh();
      setChecking(null);
    }
  };

  const save = async () => {
    if (!form || saving) return;
    setError("");
    if (!form.accountId) return setError("Выберите счёт");
    if (form.provider === "sber" && !editing && !secrets.certificate) return setError("Добавьте сертификат P12 или PFX");
    setSaving(true);
    let id: string;
    try {
      const body = new FormData();
      body.set("provider", form.provider); body.set("bank_account_id", form.accountId); body.set("sync_from", form.from);
      if (form.provider === "tbank") body.set("token", secrets.token);
      if (form.provider === "sber") {
        body.set("client_id", secrets.clientId); body.set("client_secret", secrets.clientSecret);
        body.set("refresh_token", secrets.refreshToken); body.set("passphrase", secrets.passphrase);
        if (secrets.certificate) body.set("certificate", secrets.certificate);
      }
      id = unwrapAction(await saveBankConnection(body)).id;
    } catch (e) {
      setError(actionErrorMessage(e, "Не удалось сохранить подключение банка"));
      return;
    } finally {
      setSaving(false);
    }
    const paused = editing?.status === "paused";
    close();
    await refresh();
    // Ключи сохранены, но пока их не принял банк, фоновая загрузка не идёт: проверяем сразу.
    if (paused) toast.success("Ключи сохранены. Проверим их, когда возобновите загрузку");
    else await check(id);
  };

  const pause = async (c: BankConnectionItem, paused: boolean) => {
    setPauseBusy(true); setPauseError("");
    try {
      unwrapAction(await pauseBankConnection(c.id, paused));
      await refresh();
      setPausing(null);
      if (paused) toast.success("Загрузка приостановлена");
      // Заодно проверяем ключи: их могли заменить на паузе.
      else await check(c.id);
    } catch (e) {
      const text = actionErrorMessage(e, "Не удалось изменить подключение");
      if (paused) setPauseError(text); else toast.error(text);
    } finally {
      setPauseBusy(false);
    }
  };

  const changeStart = async () => {
    if (!starting) return;
    setStartBusy(true); setStartError("");
    try {
      unwrapAction(await changeBankStart(starting.c.id, starting.from));
      setStarting(null);
      await refresh();
    } catch (e) {
      setStartError(actionErrorMessage(e, "Не удалось изменить дату начала"));
      return;
    } finally {
      setStartBusy(false);
    }
    if (starting.c.status !== "paused") await check(starting.c.id);
  };

  const disconnect = async () => {
    if (!removing) return;
    setRemoveBusy(true); setRemoveError("");
    try {
      unwrapAction(await disconnectBank(removing.id));
      await refresh();
      setRemoving(null);
      toast.success("Счёт отключён, ключи удалены");
    } catch (e) {
      setRemoveError(actionErrorMessage(e, "Не удалось отключить счёт"));
    } finally {
      setRemoveBusy(false);
    }
  };

  return <IntegrationLayout provider="banks" title="Банки" context="Выписки расчётных счетов в Сбере и Т‑Банке"
    actions={data.ready && free.length ? <Button onClick={() => open()}><Plus className="size-4" />Подключить счёт</Button> : null}>
    {!data.ready ? <IntegrationWarning>На сервере не задан ключ шифрования, подключить банк нельзя. Обратитесь к администратору</IntegrationWarning> : null}

    {data.connections.length === 0 ? <IntegrationSection title="Подключения">
      <IntegrationNotice>{free.length ? "Счета пока не подключены. Понадобится ключ банка только на чтение счетов и выписок" : <>Нет подходящего счёта. Заведите рублёвый расчётный счёт с номером в <Link href="/finance/accounts" className="text-brand hover:underline">«Счетах и кассах»</Link></>}</IntegrationNotice>
    </IntegrationSection> : null}

    {data.connections.map(c => <IntegrationSection key={c.id} title={`${BANK_NAMES[c.provider]}: ${accountLabel(c.bank_account_id)}`} description={accountOf(c.bank_account_id)?.legal_name}
      actions={<IntegrationStatus tone={c.health.tone}>{c.health.label}</IntegrationStatus>}>
      <div className="space-y-4">
        {c.status !== "paused" && (c.health.alert || c.last_error) ? <IntegrationWarning>{c.last_error ?? c.health.alert?.text}</IntegrationWarning> : null}
        <IntegrationFacts items={[
          { label: "Остаток в банке", value: c.bank_balance === null ? <span className="text-muted-foreground">Ещё не загружен</span> : <><Money value={Number(c.bank_balance)} fraction="auto" />{c.balance_at ? <span className="block text-[13px] text-muted-foreground">на <LocalDateTime value={c.balance_at} variant="dayTime" /></span> : null}</> },
          { label: "Последнее обновление", value: c.last_synced_at ? <LocalDateTime value={c.last_synced_at} variant="dayTime" /> : <span className="text-muted-foreground">Ещё не было</span> },
          { label: "Выписка загружается с", value: <>{formatDateFull(c.sync_from)}{!c.completed_at && c.last_synced_at ? <span className="block text-[13px] text-muted-foreground">Загружено до {formatDateFull(c.next_day)}</span> : null}</> },
          ...(c.secret_expires_on ? [{ label: "Client secret действует до", value: <>{formatDateFull(c.secret_expires_on)}<span className="block text-[13px] text-muted-foreground">Обновляется сам</span></> }] : []),
          ...(c.certificate_expires_on ? [{ label: "Сертификат действует до", value: formatDateFull(c.certificate_expires_on) }] : []),
        ]} />
        <div className="flex flex-wrap gap-2 max-sm:flex-col">
          <Button asChild variant="outline" size="sm"><Link href={`/settings/integrations/banks/${c.id}`}><TableProperties className="size-4" />Сверка по дням</Link></Button>
          {c.status === "paused"
            ? <Button variant="outline" size="sm" disabled={pauseBusy} onClick={() => pause(c, false)}><Play className="size-4" />Возобновить</Button>
            : <Button variant="outline" size="sm" disabled={checking !== null} aria-busy={checking === c.id || undefined} onClick={() => check(c.id)}>
              {checking === c.id ? <Loader2 className="size-4 animate-spin" /> : <RefreshCcw className="size-4" />}{checking === c.id ? "Проверяем…" : "Проверить сейчас"}
            </Button>}
          <Button variant="outline" size="sm" disabled={!data.ready || !accountOf(c.bank_account_id)} onClick={() => open(c)}><KeyRound className="size-4" />Заменить ключи</Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline" size="sm" className="max-sm:w-full sm:w-9 sm:px-0" aria-label={`Ещё действия: ${accountLabel(c.bank_account_id)}`}><MoreHorizontal className="size-4" /><span className="sm:hidden">Ещё</span></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuItem onSelect={() => { setStartError(""); setStarting({ c, from: c.sync_from }); }}><CalendarDays className="mr-2 size-4" />Изменить дату начала</DropdownMenuItem>
              {c.status !== "paused" ? <DropdownMenuItem onSelect={() => { setPauseError(""); setPausing(c); }}><Pause className="mr-2 size-4" />Приостановить</DropdownMenuItem> : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => { setRemoveError(""); setRemoving(c); }}><Unplug className="mr-2 size-4" />Отключить счёт</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </IntegrationSection>)}

    <EditDrawer open={!!form} onOpenChange={next => { if (!next && !saving) guard(close); }} title={editing ? "Замена ключей" : "Подключение счёта"}
      description={editing ? `${BANK_NAMES[editing.provider]}, ${accountLabel(editing.bank_account_id)}` : undefined}
      footer={<><Button variant="outline" disabled={saving} onClick={() => guard(close)}>Отмена</Button>
        <Button disabled={saving} aria-busy={saving || undefined} onClick={save}>{saving ? <Loader2 className="size-4 animate-spin" /> : null}{saving ? "Сохраняем…" : editing?.status === "paused" ? "Сохранить" : "Сохранить и проверить"}</Button></>}>
      {form ? <form className="space-y-9" autoComplete="off" onSubmit={e => { e.preventDefault(); void save(); }}>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
        {restoredNote ? <IntegrationWarning>{RESTORED_TEXT}. Ключи нужно ввести снова</IntegrationWarning> : null}
        {!editing ? <DrawerSection title="Счёт">
            <Field label="Банк">{() => <SegmentSwitch ariaLabel="Банк" value={form.provider} options={[{ value: "tbank", label: BANK_NAMES.tbank }, { value: "sber", label: BANK_NAMES.sber }]} onChange={provider => change({ provider })} disabled={saving} className="flex w-full [&>button]:flex-1" />}</Field>
            <Field label="Расчётный счёт" required>{control => <OptionSelect {...control} value={form.accountId} placeholder="Выберите счёт" disabled={saving}
              options={free.map(a => ({ value: a.id, label: `${a.name}, •${a.last4}, ${a.legal_name}` }))} onValueChange={accountId => change({ accountId })} />}</Field>
          <Field label="Загружать выписку с" required>{control => <DatePicker {...control} value={form.from} disabled={saving} clearable={false} toDate={new Date()} onChange={from => change({ from })} />}</Field>
        </DrawerSection> : null}
        <DrawerSection title="Ключи банка">
          {form.provider === "sber" ? <>
            {editing ? <p className="text-sm text-muted-foreground">Заполните только то, что меняете. Пустые поля останутся прежними</p> : null}
            <SecretField label="Client ID" required={!editing} value={secrets.clientId} disabled={saving} onChange={clientId => secret({ clientId })} visible />
            <SecretField label="Client secret" required={!editing} hint="Sheerly сразу заменит его своим и дальше будет обновлять сам. Секрет, которым пользуется другая программа, не подойдёт" value={secrets.clientSecret} disabled={saving} onChange={clientSecret => secret({ clientSecret })} />
            <SecretField label="Refresh token" required={!editing} hint={otherSber ? "Другому счёту Сбера нужны свои ключи, с отдельным Client ID" : undefined} value={secrets.refreshToken} disabled={saving} onChange={refreshToken => secret({ refreshToken })} />
            <Field label="Сертификат P12 или PFX" required={!editing}>{control => <label className={cn("flex min-h-10 cursor-pointer items-center gap-2 rounded-md border border-dashed px-3 py-2 text-sm text-brand", fileLabelFocusClass)}>
              <Upload className="size-4 shrink-0" aria-hidden="true" /><span className="min-w-0 break-words">{secrets.certificate?.name ?? "Выбрать файл"}</span>
              <input {...control} type="file" accept=".p12,.pfx" className="sr-only" disabled={saving} onChange={e => secret({ certificate: e.target.files?.[0] ?? null })} />
            </label>}</Field>
            <SecretField label="Пароль сертификата" required={!editing} value={secrets.passphrase} disabled={saving} onChange={passphrase => secret({ passphrase })} />
          </> : <SecretField label="Токен" hint="Нужны права только на чтение счетов и выписок" value={secrets.token} disabled={saving} onChange={token => secret({ token })} />}
        </DrawerSection>
        {error ? <p ref={errorRef} role="alert" className="text-sm text-destructive">{error}</p> : null}
      </form> : null}
    </EditDrawer>
    {dialog}

    <ConfirmDialog open={!!pausing} onOpenChange={next => { if (!next) setPausing(null); }} tone="warning" icon={Pause}
      title="Приостановить загрузку выписки?" description={`Загруженные операции останутся. После возобновления недостающие дни догрузятся.${pausing?.provider === "sber" ? " На паузе ключи Сбера не обновляются: через две недели и позже может понадобиться новый Client secret." : ""}`}
      confirmLabel="Приостановить загрузку" pendingLabel="Приостанавливаем…" busy={pauseBusy} error={pauseError || undefined} onConfirm={() => pausing && void pause(pausing, true)} />
    <ConfirmDialog open={!!starting} onOpenChange={next => { if (!next) setStarting(null); }} icon={CalendarDays}
      title="Изменить дату начала выписки?" description="Раньше прежней даты: недостающие дни догрузятся. Позже: дни до новой даты останутся, но сверять их больше не будем."
      confirmLabel="Изменить дату" pendingLabel="Сохраняем…" busy={startBusy} confirmDisabled={!starting?.from || starting.from === starting.c.sync_from} error={startError || undefined} onConfirm={() => void changeStart()}>
      {starting ? <Field label="Загружать выписку с" required>{control => <DatePicker {...control} value={starting.from} disabled={startBusy} clearable={false} toDate={new Date()} onChange={from => setStarting(v => v && { ...v, from })} />}</Field> : null}
    </ConfirmDialog>
    <ConfirmDialog open={!!removing} onOpenChange={next => { if (!next) setRemoving(null); }} tone="destructive" icon={Unplug}
      title={removing?.provider === "sber" ? "Отключить счёт Сбера?" : "Отключить счёт Т‑Банка?"} description={removing ? accountLabel(removing.bank_account_id) : undefined}
      consequences={[{ text: "Ключи и загруженная выписка удалятся", kind: "remove" }, { text: "Операции и остатки в «Финансах» не изменятся", kind: "keep" }, { text: "Выписку можно загрузить снова, если подключить счёт заново", kind: "info" }]}
      confirmLabel="Отключить счёт" pendingLabel="Отключаем…" busy={removeBusy} error={removeError || undefined} onConfirm={() => void disconnect()} />
  </IntegrationLayout>;
}

/** `new-password` — чтобы браузер не предлагал и не запоминал ключ банка как пароль от сайта. */
function SecretField({ label, hint, value, onChange, disabled, visible = false, required = true }: { label: string; hint?: string; required?: boolean; value: string; onChange: (value: string) => void; disabled: boolean; visible?: boolean }) {
  return <Field label={label} hint={hint} required={required}>{control => <Input {...control} type={visible ? "text" : "password"} autoComplete={visible ? "off" : "new-password"} spellCheck={false} value={value} disabled={disabled} onChange={e => onChange(e.target.value)} />}</Field>;
}
