"use client";
import { useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  CalendarPlus,
  Camera,
  Lock,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { ProfilePageFrame } from "@/components/shared/page-frame";
import { ProfileHeader } from "@/components/shared/profile-header";
import { ProfileSection } from "@/components/shared/profile-section";
import { ProfileDangerAction } from "@/components/shared/profile-danger-zone";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { useSaveSection } from "@/components/shared/save-bar";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ProfileTabsList, Tabs, TabsContent, TabsTrigger } from "@/components/ui/tabs";
import { unwrapAction } from "@/lib/actions/result";
import { useExitValue } from "@/hooks/use-exit-value";
import { birthdayBadge, daysUntilBirthday, sinceLabel } from "@/lib/guests/card";
import { guestFields, type GuestDetail, type GuestEditable } from "@/lib/guests/types";
import { summarizeVisits, type GuestVisits } from "@/lib/guests/visits";
import {
  loadGuest as loadGuestAction,
  saveGuest as saveGuestAction,
  uploadGuestPhoto as uploadGuestPhotoAction,
} from "../../actions";
import { GuestAvatar, ListInput } from "../../_components/guest-ui";
import { GuestAside } from "./guest-aside";
import { GuestHistoryTab } from "./guest-history-tab";
import { GuestVisitsTab } from "./guest-visits-tab";

const loadGuest = async (...a: Parameters<typeof loadGuestAction>) => unwrapAction(await loadGuestAction(...a));
const saveGuest = async (...a: Parameters<typeof saveGuestAction>) => unwrapAction(await saveGuestAction(...a));
const uploadGuestPhoto = async (...a: Parameters<typeof uploadGuestPhotoAction>) =>
  unwrapAction(await uploadGuestPhotoAction(...a));

export type GuestTab = "profile" | "preferences" | "visits" | "history" | "danger";

/** Поля, которые приходят из Quick Resto или считаются сервером: в форме их нет. */
const READ_ONLY = ["groupId", "groupTitle", "discountPercent", "sourceMissing", "issues"];
const LIST_KEYS = ["personality", "hobbies", "channels", "benefits"] as const;
const HISTORY_PAGE = 20;

type Draft = GuestEditable;

function draftOf(g: GuestDetail): Draft {
  const editable = Object.fromEntries(
    Object.entries(g.data).filter(([k]) => k in guestFields && !READ_ONLY.includes(k)),
  );
  return { name: "", ...editable } as Draft;
}

/** Пустое значение поля — одно: null, "", [] и отсутствие ключа равны. */
const norm = (v: unknown) =>
  v == null || v === "" || (Array.isArray(v) && v.length === 0) ? null : v;

const LOGIN_LABEL: Record<string, string> = {
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  instagram: "Instagram",
};

function Chips({ items }: { items: string[] }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((x) => (
        <span key={x} className="rounded-md bg-muted px-2 py-1 text-[13px]">
          {x}
        </span>
      ))}
    </div>
  );
}

/** Строка «подпись — значения» внутри секции, для того, что не правится формой. */
function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-2 sm:grid-cols-[180px_minmax(0,1fr)] sm:items-baseline">
      <span className="text-sm text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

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
  description: string;
  checked: boolean;
  disabled: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        <Label htmlFor={id}>{label}</Label>
        <span className="text-[13px] text-muted-foreground">{description}</span>
      </div>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}

function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function GuestPage({
  initial,
  venueId,
  visits,
  visitsError,
  canBook,
  initialTab,
}: {
  initial: GuestDetail;
  venueId: string;
  visits: GuestVisits | null;
  visitsError: string | null;
  canBook: boolean;
  initialTab: GuestTab;
}) {
  const [guest, setGuest] = useState<GuestDetail>(() => ({
    ...initial,
    history: initial.history.slice(0, HISTORY_PAGE),
  }));
  const [historyMore, setHistoryMore] = useState(initial.history.length > HISTORY_PAGE);
  const [loadingMore, setLoadingMore] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => draftOf(initial));
  const [photoUrl, setPhotoUrl] = useState<string | null>(initial.photoUrl ?? null);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [tab, setTab] = useState<GuestTab>(initialTab);
  const [confirm, setConfirm] = useState<"archive" | "restore" | null>(null);
  const [confirmReason, setConfirmReason] = useState("");
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const shownConfirm = useExitValue(confirm);
  const request = useRef(crypto.randomUUID());
  const file = useRef<HTMLInputElement>(null);

  const canEdit = guest.canManage && !guest.archived;
  const readOnly = !canEdit || saving;
  const base = useMemo(() => draftOf(guest), [guest]);
  const patch = useMemo(() => {
    const keys = new Set([...Object.keys(base), ...Object.keys(draft)]);
    const out: Record<string, unknown> = {};
    for (const k of keys) {
      const now = draft[k as keyof Draft];
      if (JSON.stringify(norm(now)) === JSON.stringify(norm(base[k as keyof Draft]))) continue;
      out[k] = (LIST_KEYS as readonly string[]).includes(k)
        ? ((now as string[] | undefined) ?? [])
        : (norm(now) ?? null);
    }
    return out;
  }, [base, draft]);
  const dirty = canEdit && Object.keys(patch).length > 0;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  const summary = useMemo(
    () => (visits?.canView ? summarizeVisits(visits.visits, visits.today) : null),
    [visits],
  );
  const today = visits?.today ?? localToday();
  const birthday = birthdayBadge(daysUntilBirthday(guest.data.day, guest.data.month, today));
  const since = sinceLabel(summary?.firstVisit?.businessDate ?? guest.createdAt);
  const bookHref = canBook && !guest.archived ? `/crm/hall?create=reservation&guest=${guest.id}` : null;

  /** Свежая карточка — серверным действием в состояние (см. CLAUDE.md, «Запись адреса…»). */
  async function reload() {
    const next = await loadGuest(venueId, guest.id);
    setHistoryMore(next.history.length > HISTORY_PAGE);
    setGuest({ ...next, history: next.history.slice(0, HISTORY_PAGE) });
    setDraft(draftOf(next));
    setPhotoUrl(next.photoUrl ?? null);
    return next;
  }

  async function save(): Promise<boolean> {
    setSaving(true);
    try {
      await saveGuest({
        venue: venueId,
        action: "update",
        id: guest.id,
        revision: guest.revision,
        request: request.current,
        patch,
        reason: reason.trim(),
      });
      request.current = crypto.randomUUID();
      setReason("");
      try {
        await reload();
      } catch {
        toast.error("Сохранили, но не удалось обновить карточку. Обновите страницу");
      }
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось сохранить карточку гостя");
      return false;
    } finally {
      setSaving(false);
    }
  }

  function reset() {
    setDraft(base);
    setPhotoUrl(guest.photoUrl ?? null);
    setReason("");
  }

  const bar = useSaveSection({
    dirty,
    saving,
    save,
    reset,
    blocked: !draft.name?.trim()
      ? "Укажите имя гостя"
      : !reason.trim()
        ? "Укажите основание изменения"
        : null,
  });

  async function photoSelected(f: File | undefined) {
    if (!f) return;
    setUploading(true);
    try {
      const form = new FormData();
      form.set("photo", f);
      const result = await uploadGuestPhoto(venueId, form);
      set("photoPath", result.path);
      setPhotoUrl(result.url);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось загрузить фотографию");
    } finally {
      setUploading(false);
      if (file.current) file.current.value = "";
    }
  }

  async function changeArchive() {
    if (!confirm) return;
    setConfirmBusy(true);
    setConfirmError(null);
    try {
      await saveGuest({
        venue: venueId,
        action: confirm,
        id: guest.id,
        revision: guest.revision,
        request: request.current,
        patch: {},
        reason: confirmReason.trim(),
      });
      request.current = crypto.randomUUID();
      const done = confirm;
      setConfirm(null);
      setConfirmReason("");
      toast.success(done === "archive" ? "Гость в архиве" : "Гость восстановлен");
      try {
        await reload();
      } catch {
        toast.error("Не удалось обновить карточку. Обновите страницу");
      }
    } catch (e) {
      setConfirmError(e instanceof Error ? e.message : "Не удалось сохранить");
    } finally {
      setConfirmBusy(false);
    }
  }

  async function moreHistory() {
    const last = guest.history[guest.history.length - 1];
    if (!last) return;
    setLoadingMore(true);
    try {
      const next = await loadGuest(venueId, guest.id, last.id);
      setHistoryMore(next.history.length > HISTORY_PAGE);
      setGuest((old) => ({ ...old, history: [...old.history, ...next.history.slice(0, HISTORY_PAGE)] }));
    } catch {
      toast.error("Не удалось загрузить историю");
    } finally {
      setLoadingMore(false);
    }
  }

  const logins = guest.data.logins ?? [];
  const cars = guest.data.cars ?? [];
  const fromVisits =
    summary &&
    (summary.hookahMixes.length > 0 || summary.wantsConsole || summary.wantsVip || summary.wishes.length > 0);

  const textField = (key: keyof Draft, label: string, placeholder?: string) => (
    <Field id={`guest-${key}`} label={label}>
      {(control) => (
        <Input
          {...control}
          value={(draft[key] as string | null | undefined) ?? ""}
          disabled={readOnly}
          placeholder={placeholder}
          maxLength={key === "gender" ? 500 : 4000}
          onChange={(e) => set(key, (e.target.value || null) as never)}
        />
      )}
    </Field>
  );
  const listField = (key: (typeof LIST_KEYS)[number], label: string, placeholder: string) => (
    <Field id={`guest-${key}`} label={label} hint="Через запятую">
      {(control) => (
        <ListInput
          {...control}
          value={draft[key]}
          disabled={readOnly}
          placeholder={placeholder}
          onChange={(values) => set(key, values)}
        />
      )}
    </Field>
  );

  const locked = !canEdit
    ? {
        tone: "locked" as const,
        message: guest.archived
          ? "Гость в архиве. Чтобы менять карточку, восстановите его"
          : "Менять карточку могут те, у кого есть право управлять гостями",
      }
    : undefined;

  return (
    <div className="flex flex-1 flex-col">
      <Breadcrumbs
        items={[{ label: "CRM" }, { label: "Гости", href: "/crm/guests" }, { label: guest.data.name ?? "Гость" }]}
      />
      <ProfilePageFrame
        aside={
          <GuestAside
            guest={guest}
            visits={visitsError ? { canView: false, visits: [], today: null } : visits}
            summary={summary}
            onOpenVisits={() => setTab("visits")}
            onOpenHistory={() => setTab("history")}
          />
        }
      >
        <ProfileHeader
          name={draft.name?.trim() || guest.data.name || "Гость"}
          wrapName
          avatar={<GuestAvatar large guest={{ photoUrl, data: { name: guest.data.name } }} />}
          avatarEdit={
            canEdit && !uploading
              ? { label: photoUrl ? "Изменить фото" : "Добавить фото", onClick: () => file.current?.click() }
              : undefined
          }
          actions={
            bookHref ? (
              <Button asChild>
                <Link href={bookHref}>
                  <CalendarPlus className="size-4" />
                  Новый резерв
                </Link>
              </Button>
            ) : undefined
          }
        >
          {since && <span className="text-sm text-muted-foreground">Гость {since}</span>}
          {guest.archived && <StatusBadge>В архиве</StatusBadge>}
          {guest.data.regular && <StatusBadge tone="success">Постоянный гость</StatusBadge>}
          {guest.data.recognized && <StatusBadge tone="accent">Узнаём в лицо</StatusBadge>}
          {birthday && !guest.archived && <StatusBadge tone="warning">{birthday}</StatusBadge>}
        </ProfileHeader>
        <input
          ref={file}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(e) => void photoSelected(e.target.files?.[0])}
        />

        <Tabs value={tab} onValueChange={(v) => setTab(v as GuestTab)}>
          <ProfileTabsList>
            <TabsTrigger value="profile">Профиль</TabsTrigger>
            <TabsTrigger value="preferences">Предпочтения</TabsTrigger>
            <TabsTrigger value="visits">Визиты</TabsTrigger>
            <TabsTrigger value="history">История</TabsTrigger>
            {guest.canManage && <TabsTrigger value="danger">Опасная зона</TabsTrigger>}
          </ProfileTabsList>

          <TabsContent value="profile" className="flex flex-col gap-5 data-[state=inactive]:hidden">
            {guest.data.issues && guest.data.issues.length > 0 && (
              <div className="flex gap-3 rounded-[14px] border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-800 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                <div className="flex flex-col gap-1">
                  {guest.data.issues.map((i) => (
                    <p key={i}>{i}</p>
                  ))}
                </div>
              </div>
            )}
            <ProfileSection title="Основное" locked={locked}>
              <form
                className="flex flex-col gap-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (dirty && !saving && reason.trim() && draft.name?.trim()) void save();
                }}
              >
                {/* Enter в поле сохраняет; видимая кнопка — в полосе. */}
                <button type="submit" tabIndex={-1} aria-hidden className="sr-only" />
                <Field id="guest-name" label="Имя гостя" required>
                  {(control) => (
                    <Input
                      {...control}
                      value={draft.name ?? ""}
                      disabled={readOnly}
                      maxLength={500}
                      onChange={(e) => set("name", e.target.value)}
                    />
                  )}
                </Field>
                {guest.canDetails && (
                  <Field id="guest-contacts" label="Телефон и другие контакты">
                    {(control) => (
                      <Textarea
                        {...control}
                        rows={2}
                        maxLength={4000}
                        disabled={readOnly}
                        placeholder="+7 900 000-00-00"
                        value={draft.contacts ?? ""}
                        onChange={(e) => set("contacts", e.target.value || null)}
                      />
                    )}
                  </Field>
                )}
                <fieldset className="flex flex-col gap-2">
                  <legend className="mb-2 text-sm font-medium">День рождения</legend>
                  <div className="grid max-w-sm grid-cols-3 gap-3">
                    {(["day", "month", "year"] as const).map((key, i) => (
                      <Input
                        key={key}
                        type="number"
                        inputMode="numeric"
                        aria-label={["День", "Месяц", "Год"][i]}
                        min={key === "year" ? 1900 : 1}
                        max={key === "day" ? 31 : key === "month" ? 12 : 2100}
                        placeholder={["День", "Месяц", "Год"][i]}
                        disabled={readOnly}
                        value={draft[key] ?? ""}
                        onChange={(e) => set(key, e.target.value ? Number(e.target.value) : null)}
                      />
                    ))}
                  </div>
                  <span className="text-[13px] text-muted-foreground">Год можно не указывать</span>
                </fieldset>
                <div className="flex flex-col gap-4 border-t pt-4">
                  <SwitchRow
                    id="guest-regular"
                    label="Постоянный гость"
                    description="Отмечается в «Резервах» и списке гостей"
                    checked={draft.regular === true}
                    disabled={readOnly}
                    onChange={(v) => set("regular", v)}
                  />
                  <SwitchRow
                    id="guest-recognized"
                    label="Узнаём в лицо"
                    description="Команда знает гостя и встречает по имени"
                    checked={draft.recognized === true}
                    disabled={readOnly}
                    onChange={(v) => set("recognized", v)}
                  />
                </div>
                {canEdit && draft.photoPath && (
                  <div className="flex items-center justify-between gap-4 border-t pt-4">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-sm font-medium">Фотография</span>
                      <span className="text-[13px] text-muted-foreground">
                        JPEG, PNG или WebP до 5 МБ
                      </span>
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <Button type="button" variant="outline" size="sm" disabled={uploading} onClick={() => file.current?.click()}>
                        <Camera className="size-4" />
                        Заменить
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          set("photoPath", null);
                          setPhotoUrl(null);
                        }}
                      >
                        <Trash2 className="size-4" />
                        Убрать
                      </Button>
                    </div>
                  </div>
                )}
              </form>
            </ProfileSection>

            {guest.canDetails && (logins.length > 0 || cars.length > 0) && (
              <ProfileSection title="Связь и машины" description="Добавляются при резерве в «Резервах»">
                <div className="flex flex-col gap-4">
                  {logins.length > 0 && (
                    <InfoRow label="Мессенджеры">
                      <Chips items={logins.map((l) => `${LOGIN_LABEL[l.kind] ?? l.kind} ${l.value}`)} />
                    </InfoRow>
                  )}
                  {cars.length > 0 && (
                    <InfoRow label="Номера машин">
                      <Chips items={cars} />
                    </InfoRow>
                  )}
                </div>
              </ProfileSection>
            )}

            {guest.canDetails ? (
              <ProfileSection title="Заметки" description="Что важно знать команде: где любит сидеть, чего избегать" locked={locked}>
                <Textarea
                  aria-label="Заметки"
                  rows={4}
                  maxLength={4000}
                  disabled={readOnly}
                  placeholder="Например: просит не сажать у входа"
                  value={draft.note ?? ""}
                  onChange={(e) => set("note", e.target.value || null)}
                />
              </ProfileSection>
            ) : (
              <p className="flex items-center gap-2 px-1 text-[13px] text-muted-foreground">
                <Lock className="size-3.5" aria-hidden />
                Контакты, заметки и предпочтения видны с правом просмотра подробностей гостей
              </p>
            )}
          </TabsContent>

          <TabsContent value="preferences" className="flex flex-col gap-5 data-[state=inactive]:hidden">
            {!guest.canDetails ? (
              <EmptyState
                icon={Lock}
                title="Предпочтения скрыты"
                description="Предпочтения гостя видны с правом просмотра подробностей гостей"
              />
            ) : (
              <>
                {fromVisits && summary && (
                  <ProfileSection title="Из резервов" description="Собирается само по прошлым резервам гостя">
                    <div className="flex flex-col gap-4">
                      {summary.hookahMixes.length > 0 && (
                        <InfoRow label="Кальян">
                          <Chips items={summary.hookahMixes} />
                        </InfoRow>
                      )}
                      {(summary.wantsConsole || summary.wantsVip) && (
                        <InfoRow label="Пожелания к столу">
                          <Chips
                            items={[
                              ...(summary.wantsConsole ? [summary.wantsConsole === "ps5" ? "PlayStation 5" : "PlayStation 4"] : []),
                              ...(summary.wantsVip ? ["VIP-стол"] : []),
                            ]}
                          />
                        </InfoRow>
                      )}
                      {summary.wishes.length > 0 && (
                        <InfoRow label="Просили">
                          <ul className="flex flex-col gap-1 text-sm">
                            {summary.wishes.map((w) => (
                              <li key={w}>{w}</li>
                            ))}
                          </ul>
                        </InfoRow>
                      )}
                    </div>
                  </ProfileSection>
                )}
                <ProfileSection title="Напитки и общение" locked={locked}>
                  <div className="grid gap-4 sm:grid-cols-2">
                    {textField("alcohol", "Предпочтения в напитках", "Сухое белое, без алкоголя по будням")}
                    {textField("sociability", "Общительность", "Любит поговорить с официантом")}
                    {listField("personality", "Характер", "Спокойный, пунктуальный")}
                    {listField("hobbies", "Увлечения", "Теннис, путешествия")}
                  </div>
                </ProfileSection>
                <ProfileSection title="Подробнее" locked={locked}>
                  <div className="grid gap-4 sm:grid-cols-2">
                    {textField("work", "Работа", "Маркетинг, часто с коллегами")}
                    {textField("gender", "Пол")}
                    {textField("instagram", "Instagram", "@nickname")}
                    {textField("mobility", "Перемещения", "Приезжает на машине")}
                    {listField("channels", "Каналы связи", "Telegram, звонок")}
                    {listField("benefits", "Привилегии", "Комплимент на день рождения")}
                  </div>
                </ProfileSection>
              </>
            )}
          </TabsContent>

          <TabsContent value="visits">
            <GuestVisitsTab
              data={visits}
              error={visitsError}
              activeVenueId={venueId}
              bookHref={bookHref}
              multiVenue={summary?.multiVenue ?? false}
            />
          </TabsContent>

          <TabsContent value="history">
            <GuestHistoryTab
              history={guest.history}
              more={historyMore}
              loadingMore={loadingMore}
              onMore={() => void moreHistory()}
            />
          </TabsContent>

          {guest.canManage && (
            <TabsContent value="danger" className="flex flex-col gap-3 data-[state=inactive]:hidden">
              {guest.archived ? (
                <ProfileDangerAction
                  icon={ArchiveRestore}
                  title="Вернуть из архива"
                  description="Гость снова появится в списке, поиске и при резерве в «Резервах»"
                  actionLabel="Восстановить"
                  onAction={() => setConfirm("restore")}
                />
              ) : (
                <ProfileDangerAction
                  icon={Archive}
                  title="Убрать в архив"
                  description="Гость пропадёт из списка и поиска. Визиты и история сохранятся, вернуть можно в любой момент"
                  actionLabel="В архив"
                  disabled={dirty}
                  onAction={() => setConfirm("archive")}
                />
              )}
              {dirty && !guest.archived && (
                <p className="px-1 text-[13px] text-muted-foreground">Сначала сохраните или отмените изменения</p>
              )}
            </TabsContent>
          )}
        </Tabs>

        {dirty && (tab === "profile" || tab === "preferences") && (
          <ProfileSection
            title="Основание изменения"
            description="Обязательно — попадёт в историю гостя рядом с изменениями"
          >
            <Input
              aria-label="Основание изменения"
              value={reason}
              maxLength={1000}
              placeholder="Например: гость сам попросил поправить"
              disabled={saving}
              onChange={(e) => setReason(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && reason.trim() && draft.name?.trim() && !saving) void save();
              }}
            />
          </ProfileSection>
        )}
        {bar}
      </ProfilePageFrame>

      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(o) => {
          if (!o && !confirmBusy) {
            setConfirm(null);
            setConfirmError(null);
          }
        }}
        title={shownConfirm === "archive" ? "Переместить гостя в архив?" : "Восстановить гостя?"}
        description={
          shownConfirm === "archive"
            ? "Визиты и история сохранятся. Вернуть гостя можно на вкладке «Опасная зона»"
            : undefined
        }
        confirmLabel={shownConfirm === "archive" ? "В архив" : "Восстановить"}
        pendingLabel="Сохраняем…"
        tone={shownConfirm === "archive" ? "warning" : undefined}
        icon={shownConfirm === "archive" ? Archive : ArchiveRestore}
        busy={confirmBusy}
        confirmDisabled={!confirmReason.trim()}
        error={confirmError}
        onConfirm={() => void changeArchive()}
      >
        <Field id="guest-archive-reason" label="Основание" required>
          {(control) => (
            <Textarea
              {...control}
              value={confirmReason}
              maxLength={1000}
              onChange={(e) => setConfirmReason(e.target.value)}
            />
          )}
        </Field>
      </ConfirmDialog>
    </div>
  );
}
