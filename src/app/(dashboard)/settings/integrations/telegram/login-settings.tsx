"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Pencil, Plus, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useHydrated } from "@/hooks/use-hydrated";
import { actionErrorMessage, unwrapAction } from "@/lib/actions/result";
import { deploySafe, useDeployDraft, useRestoredDraft } from "@/lib/deploy/client";
import { applyDraftChanges, draftChanges } from "@/lib/deploy/draft-patch";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import { TELEGRAM_LOGIN_PATHS, TELEGRAM_TRIAL_HREF } from "@/lib/telegram-login/paths";
import { saveTelegramLogin as saveTelegramLoginRaw, type TelegramLoginSettings } from "./actions";
import { CopyValue } from "../_components/copy-value";
import { IntegrationFacts, IntegrationNotice, IntegrationSection } from "../_components/integration-layout";

const saveTelegramLogin = deploySafe(saveTelegramLoginRaw);
const FORM = "integrations.telegram-login";

/** «Вход через Telegram»: Client ID бота и «Требовать подключение Telegram». Меняет владелец. */
export function LoginSettings({ saved, editable, siteUrl, onSaved }: {
  saved: TelegramLoginSettings; editable: boolean; siteUrl: string; onSaved: (value: TelegramLoginSettings) => void;
}) {
  const [form, setForm] = useState<TelegramLoginSettings | null>(null);
  const [restoredNote, setRestoredNote] = useState(false);
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const hydrated = useHydrated();
  const origin = siteUrl.replace(/\/$/, "") || (hydrated ? window.location.origin : "");

  useDeployDraft(FORM, !!form, form && draftChanges(saved, form));
  const [restored, dropRestored] = useRestoredDraft<Partial<TelegramLoginSettings>>(FORM);
  useEffect(() => {
    if (!restored) return;
    dropRestored();
    if (!editable) return;
    const patch: Partial<TelegramLoginSettings> = {};
    if (typeof restored.clientId === "string") patch.clientId = restored.clientId.slice(0, 15);
    if (typeof restored.require === "boolean") patch.require = restored.require;
    setForm(applyDraftChanges(saved, patch));
    setError("");
    setRestoredNote(true);
  }, [restored, dropRestored, editable, saved]);

  const open = () => { setForm(saved); setError(""); setRestoredNote(false); };
  const save = async () => {
    if (!form || busy) return;
    setBusy(true); setError("");
    try {
      onSaved(unwrapAction(await saveTelegramLogin(form)));
      setForm(null);
      toast.success("Сохранено");
    } catch (e) { setError(actionErrorMessage(e, "Не удалось сохранить вход через Telegram")); }
    finally { setBusy(false); }
  };

  return <IntegrationSection title="Вход через Telegram" description="Сотрудник подключает свой Telegram кнопкой, числовой ID вписывать не нужно"
    actions={editable ? <>{saved.clientId ? <Button asChild variant="outline" size="sm"><Link href={TELEGRAM_TRIAL_HREF}><Send className="size-4" />Проверить вход</Link></Button> : null}<Button variant="outline" size="sm" onClick={open}>{saved.clientId ? <Pencil className="size-4" /> : <Plus className="size-4" />}{saved.clientId ? "Изменить" : "Настроить"}</Button></> : null}>
    <IntegrationFacts items={[
      { label: "Client ID", value: saved.clientId || <span className="text-muted-foreground">Не настроен</span> },
      { label: "Требовать подключение Telegram", value: saved.require ? "Включено" : "Выключено" },
    ]} />
    {!editable ? <IntegrationNotice>Вход через Telegram настраивает владелец организации</IntegrationNotice> : null}

    <EditDrawer open={!!form} onOpenChange={o => { if (!o && !busy) setForm(null); }} title="Вход через Telegram"
      description="В @BotFather откройте своего бота → Login Widget: добавьте адреса и скопируйте Client ID"
      footer={<><Button variant="outline" disabled={busy} onClick={() => setForm(null)}>Отмена</Button><Button disabled={busy} onClick={() => void save()}>{busy ? "Сохраняем…" : "Сохранить"}</Button></>}>
      {form ? <form className="flex flex-col gap-5" onSubmit={e => { e.preventDefault(); void save(); }}>
        {restoredNote ? <p role="status" className="text-sm text-amber-700 dark:text-amber-400">{RESTORED_TEXT}</p> : null}
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">Trusted Origins</p>
          <CopyValue value={origin} label="адрес приложения" />
        </div>
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">Redirect URIs</p>
          {TELEGRAM_LOGIN_PATHS.map(path => <CopyValue key={path} value={origin + path} label={`адрес ${path}`} />)}
          <p className="text-xs text-muted-foreground">Нужны все: без адреса страницы вход на ней не откроется</p>
        </div>
        <Field label="Client ID" hint="Число из того же раздела @BotFather. Client Secret не нужен">
          {control => <Input {...control} inputMode="numeric" autoComplete="off" placeholder="123456789" value={form.clientId} disabled={busy}
            onChange={e => { const clientId = e.target.value.replace(/\D+/g, "").slice(0, 15); setForm({ clientId, require: clientId ? form.require : false }); }} />}
        </Field>
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="tg-require">Требовать подключение Telegram</Label>
            <Switch id="tg-require" checked={form.require} disabled={busy || !form.clientId} onCheckedChange={require => setForm({ ...form, require })} />
          </div>
          <p className="text-xs text-muted-foreground">Пока сотрудник не подключит Telegram, вместо приложения он видит только экран подключения. На рабочей станции его лишь просят сделать это с телефона</p>
          <p className="text-xs text-muted-foreground">Сначала сохраните Client ID и нажмите «Проверить вход»: откроется экран, который увидят сотрудники. Без пробного входа на нём переключатель не включится</p>
        </div>
        {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form> : null}
    </EditDrawer>
  </IntegrationSection>;
}
