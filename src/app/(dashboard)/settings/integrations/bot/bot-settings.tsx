"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { History, Loader2, Pencil, Plus, RefreshCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { OptionSelect } from "@/components/ui/option-select";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { LocalDateTime } from "@/components/shared/local-date-time";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { unwrapAction, actionErrorMessage } from "@/lib/actions/result";
import { deploySafe, useDeployDraft, useRestoredDraft } from "@/lib/deploy/client";
import { applyDraftChanges, draftChanges } from "@/lib/deploy/draft-patch";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import type { IntegrationVenue } from "@/lib/integrations/settings";
import { botBaseUrlError, botStatus, normalizeBotBaseUrl, type BotResultSummary } from "@/lib/guests/bot-connection";
import { readBotConnection, resyncBot as resyncBotRaw, saveBotConnection as saveBotConnectionRaw, syncBotNow as syncBotNowRaw, type BotConnectionView } from "./actions";
import { IntegrationFacts, IntegrationLayout, IntegrationNotice, IntegrationSection, IntegrationStatus, IntegrationWarning } from "../_components/integration-layout";

// Пишущие действия — через `deploySafe`: «старая страница» после выкатки перезагружает экран
// с черновиком формы (CLAUDE.md, «Выкатка не должна терять и задваивать записи»).
const saveBotConnection = deploySafe(saveBotConnectionRaw);
const syncBotNow = deploySafe(syncBotNowRaw);
const resyncBot = deploySafe(resyncBotRaw);

const FORM = "integrations.bot";
const TITLE = "Telegram-бот гостей";
const MORE_TEXT = "Загружена часть гостей, остальные догрузятся в следующих опросах";

/** Поля формы. Ключа здесь нет: он не попадает ни в черновик, ни обратно в браузер. */
type Form = { baseUrl: string; venueId: string; botVenueId: string; enabled: boolean };

function formOf(c: BotConnectionView, activeVenue: string): Form {
  return c ? { baseUrl: c.baseUrl, venueId: c.venueId, botVenueId: String(c.botVenueId), enabled: c.enabled }
    : { baseUrl: "", venueId: activeVenue, botVenueId: "1", enabled: true };
}

function resultText(r: BotResultSummary) {
  return `Новых ${r.created}, связано ${r.linked}, обновлено ${r.updated}`;
}

export function BotSettings({ initial, venues, activeVenue, owner }: {
  initial: BotConnectionView; venues: IntegrationVenue[]; activeVenue: string; owner: boolean;
}) {
  const [connection, setConnection] = useState(initial);
  const [form, setForm] = useState<Form | null>(null), [key, setKey] = useState("");
  const [restoredNote, setRestoredNote] = useState(false);
  const [error, setError] = useState(""), [urlError, setUrlError] = useState(""), [saving, setSaving] = useState(false), [syncing, setSyncing] = useState(false);
  const [resyncOpen, setResyncOpen] = useState(false), [resyncing, setResyncing] = useState(false), [resyncError, setResyncError] = useState("");
  const base = formOf(connection, activeVenue);

  // Правка существующего подключения хранит только изменённые поля (`draftChanges`).
  useDeployDraft(FORM, !!form, form && draftChanges(connection ? base : null, form));
  const [restored, dropRestored] = useRestoredDraft<Partial<Form>>(FORM);
  useEffect(() => {
    if (!restored) return;
    dropRestored();
    if (!owner) return;
    const patch: Partial<Form> = {};
    if (typeof restored.baseUrl === "string") patch.baseUrl = restored.baseUrl.slice(0, 500);
    if (typeof restored.venueId === "string" && venues.some(v => v.id === restored.venueId)) patch.venueId = restored.venueId;
    if (typeof restored.botVenueId === "string") patch.botVenueId = restored.botVenueId.slice(0, 7);
    if (typeof restored.enabled === "boolean") patch.enabled = restored.enabled;
    setForm(applyDraftChanges(base, patch));
    setKey("");
    setError("");
    setRestoredNote(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restored, dropRestored]);

  const refresh = async () => { try { setConnection(unwrapAction(await readBotConnection())); } catch { /* останется прежнее состояние */ } };
  const open = () => { setForm(base); setKey(""); setError(""); setUrlError(""); setRestoredNote(false); };
  const close = () => { if (!saving) { setForm(null); setKey(""); setRestoredNote(false); } };

  const save = async () => {
    if (!form || saving) return;
    const botVenueId = Number(form.botVenueId.trim());
    setError("");
    // Адрес проверяем здесь тем же правилом, что сервер: ошибка — под полем адреса.
    const badUrl = botBaseUrlError(normalizeBotBaseUrl(form.baseUrl));
    setUrlError(badUrl ?? "");
    if (badUrl) return;
    setSaving(true);
    try {
      unwrapAction(await saveBotConnection({ baseUrl: form.baseUrl, key, venueId: form.venueId, botVenueId: Number.isFinite(botVenueId) ? botVenueId : NaN, enabled: form.enabled }));
      await refresh();
      setForm(null); setKey(""); setRestoredNote(false);
      toast.success(connection ? "Подключение сохранено" : "Бот подключён");
    } catch (e) {
      setError(actionErrorMessage(e, "Не удалось сохранить подключение бота"));
    } finally {
      setSaving(false);
    }
  };

  const syncNow = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const r = unwrapAction(await syncBotNow());
      await refresh();
      if (r.error) toast.error(r.error);
      else if (r.more) toast.success(MORE_TEXT);
      else toast.success(`Опрос завершён. ${resultText(r.summary)}`);
    } catch (e) {
      toast.error(actionErrorMessage(e, "Не удалось опросить бота"));
      await refresh();
    } finally {
      setSyncing(false);
    }
  };

  const resync = async () => {
    if (resyncing) return;
    setResyncing(true);
    setResyncError("");
    try {
      unwrapAction(await resyncBot());
      await refresh();
      setResyncOpen(false);
      toast.success("Гости бота загрузятся заново в ближайшие минуты");
    } catch (e) {
      setResyncError(actionErrorMessage(e, "Не удалось загрузить гостей бота заново"));
    } finally {
      setResyncing(false);
    }
  };

  const venueName = (id: string) => venues.find(v => v.id === id)?.name ?? "Заведение недоступно";
  const { label: status, tone } = botStatus(connection);

  return <IntegrationLayout provider="bot" title={TITLE}
    status={<IntegrationStatus tone={tone}>{status}</IntegrationStatus>}
    context="Предпочтения гостей из бота в карточке гостя"
    actions={owner && connection?.enabled ? <Button variant="outline" disabled={syncing} aria-busy={syncing || undefined} onClick={syncNow}>
      {syncing ? <Loader2 className="size-4 animate-spin" /> : <RefreshCcw className="size-4" />}{syncing ? "Опрашиваем…" : "Обновить сейчас"}
    </Button> : null}>

    {!owner ? <IntegrationSection title="Подключение"><IntegrationNotice>Настройка доступна владельцу организации</IntegrationNotice></IntegrationSection> : <>
      {connection?.enabled && connection.lastError ? <IntegrationWarning>{connection.lastError}</IntegrationWarning> : null}

      {connection ? <IntegrationSection title="Опрос бота" description="Новые и изменённые гости бота приходят раз в 5 минут"
        actions={connection.enabled ? <Button variant="outline" size="sm" onClick={() => { setResyncError(""); setResyncOpen(true); }}><History className="size-4" />Загрузить заново</Button> : null}>
        <IntegrationFacts items={[
          { label: "Последний успешный опрос", value: connection.lastOkAt ? <LocalDateTime value={connection.lastOkAt} variant="dayTime" /> : <span className="text-muted-foreground">Ещё не было</span> },
          ...(connection.lastError ? [{ label: "Последняя ошибка", value: <>{connection.lastError}{connection.lastErrorAt ? <span className="block text-[13px] text-muted-foreground"><LocalDateTime value={connection.lastErrorAt} variant="dayTime" /></span> : null}</> }] : []),
          // Итоги неудачного опроса (обычно нули) не показываем: важна ошибка.
          ...(connection.lastError ? [] : [{ label: "Итоги последнего опроса", value: connection.lastResult
            ? <>{resultText(connection.lastResult)}{connection.lastResult.more ? <span className="block text-[13px] text-muted-foreground">{MORE_TEXT}</span> : null}</>
            : <span className="text-muted-foreground">Опросов ещё не было</span> }]),
        ]} />
      </IntegrationSection> : null}

      {connection ? <IntegrationSection title="Подключение" actions={<Button variant="outline" size="sm" onClick={open}><Pencil className="size-4" />Изменить</Button>}>
        <IntegrationFacts items={[
          { label: "Адрес бота", value: <span className="break-all">{connection.baseUrl}</span> },
          { label: "Ключ", value: "Ключ сохранён" },
          { label: "Заведение", value: venueName(connection.venueId) },
          { label: "Номер заведения в боте", value: connection.botVenueId },
          { label: "Опрос", value: connection.enabled ? "Включён" : <span className="text-muted-foreground">Выключен</span> },
        ]} />
      </IntegrationSection> : <IntegrationSection title="Бот не подключён" description="Укажите адрес бота и ключ, которые выдал разработчик бота"
        actions={venues.length ? <Button size="sm" onClick={open}><Plus className="size-4" />Подключить бота</Button> : null}>
        {venues.length ? <IntegrationNotice>После подключения вкусы, миксы и избранное гостей из бота появятся в карточке гостя</IntegrationNotice>
          : <IntegrationNotice>Сначала <Link href="/org/venues" className="text-brand hover:underline">добавьте заведение</Link></IntegrationNotice>}
      </IntegrationSection>}
    </>}

    <EditDrawer open={!!form} onOpenChange={o => { if (!o) close(); }} title={connection ? "Подключение бота" : "Подключить бота"}
      footer={<><Button variant="outline" disabled={saving} onClick={close}>Отмена</Button>
        <Button status={saving ? "pending" : "idle"} disabled={!form?.baseUrl.trim() || !form?.venueId || (!connection && !key.trim())} onClick={save}>{connection ? "Сохранить" : "Подключить"}</Button></>}>
      {form ? <div className="flex flex-col gap-5">
        {restoredNote ? <IntegrationWarning>{RESTORED_TEXT}</IntegrationWarning> : null}
        <Field label="Адрес бота" required error={urlError || undefined}
          hint={connection ? "Начинается с https://. Адрес того же бота: при переезде на новый домен. Другой бот подключать нельзя — гости смешаются" : "Начинается с https://"}>
          {control => <Input {...control} value={form.baseUrl} disabled={saving} autoComplete="off" inputMode="url" placeholder="https://"
            onChange={e => { setForm({ ...form, baseUrl: e.target.value }); setUrlError(""); }} />}
        </Field>
        <Field label="Ключ" required={!connection} hint={connection ? "Ключ сохранён. Оставьте поле пустым, чтобы не менять его" : "Выдаёт разработчик бота"}>
          {control => <Input {...control} type="password" autoComplete="new-password" value={key} disabled={saving}
            placeholder={connection ? "Новый ключ" : undefined} onChange={e => setKey(e.target.value)} />}
        </Field>
        <Field label="Заведение" required hint="К нему относятся гости из бота">
          {control => <OptionSelect id={control.id} aria-label="Заведение" value={form.venueId} disabled={saving}
            onValueChange={venueId => setForm({ ...form, venueId })} options={venues.map(v => ({ value: v.id, label: v.name }))} />}
        </Field>
        <Field label="Номер заведения в боте" required hint="Обычно 1">
          {control => <Input {...control} value={form.botVenueId} disabled={saving} inputMode="numeric" autoComplete="off" className="max-w-32"
            onChange={e => setForm({ ...form, botVenueId: e.target.value.replace(/\D/g, "").slice(0, 7) })} />}
        </Field>
        <label className="flex items-center justify-between gap-3 text-sm font-medium">Опрашивать бота
          <Switch checked={form.enabled} disabled={saving} onCheckedChange={enabled => setForm({ ...form, enabled })} />
        </label>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      </div> : null}
    </EditDrawer>

    <ConfirmDialog open={resyncOpen} onOpenChange={setResyncOpen} busy={resyncing} error={resyncError || undefined}
      icon={History} title="Загрузить гостей бота заново?" confirmLabel="Загрузить заново" pendingLabel="Загружаем…"
      description="Нужно, если в карточках не хватает данных из бота."
      consequences={[
        { kind: "info", text: "Приложение перечитает всех гостей бота с начала, это займёт несколько опросов" },
        { kind: "keep", text: "Дублей не будет: уже связанные гости обновятся в своих карточках" },
      ]}
      onConfirm={resync} />
  </IntegrationLayout>;
}
