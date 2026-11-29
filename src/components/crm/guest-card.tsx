"use client";
/* eslint-disable @next/next/no-img-element -- Private signed photo URLs are served directly, never cached by the image optimizer. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Archive, ArchiveRestore, Camera, ChevronLeft, ChevronRight, RotateCcw, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { ExpandPanel } from "@/components/shared/overview-toggle";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { DrawerAvatar, DrawerSection, DrawerStatus, DrawerTimeline, DrawerTimelineItem } from "@/components/ui/drawer-blocks";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useExitValue } from "@/hooks/use-exit-value";
import { unwrapAction, type ActionResult } from "@/lib/actions/result";
import { personInitials } from "@/lib/format/initials";
import { lastVisitText } from "@/lib/guests/last-visit";
import { formatGuestBirthday } from "@/lib/guests/source";
import { guestFields, guestHistoryActions, type Guest, type GuestDetail, type GuestEditable } from "@/lib/guests/types";
import { cn } from "@/lib/utils";
import {
  loadGuest as loadGuestAction,
  saveGuest as saveGuestAction,
  uploadGuestPhoto as uploadGuestPhotoAction,
} from "@/app/(dashboard)/crm/guests/actions";

/**
 * Полная карточка гостя — просмотр («Детали», «История»), правка, новый гость,
 * архив. Одна на базу гостей (`/crm/guests`, своя панель `EditDrawer`) и на
 * «Резервы» (`/crm/hall`, режим мини-карточки резерва в той же панели).
 *
 * Хук держит состояние и отдаёт части панели (`title`, `titleAccessory`,
 * `footer`, `body`) и окна подтверждений (`dialogs`) — панель рисует
 * вызывающий. Права — с сервера в карточке: `canManage` (править, архив),
 * `canDetails` (контакты и предпочтения).
 */

/** Действия карточки: по умолчанию — из базы гостей; «Резервы» дают те же, учтённые в своём шлюзе адреса. */
export type GuestCardActions = {
  loadGuest: typeof loadGuestAction;
  saveGuest: typeof saveGuestAction;
  uploadGuestPhoto: typeof uploadGuestPhotoAction;
};

const defaultActions: GuestCardActions = {
  loadGuest: loadGuestAction,
  saveGuest: saveGuestAction,
  uploadGuestPhoto: uploadGuestPhotoAction,
};

export type GuestCardChange = "create" | "update" | "archive" | "restore";

/** То, что о госте уже известно до загрузки (из резерва): шапка карточки открывается сразу с ним. */
export type GuestPreview = {
  name: string;
  photoUrl: string | null;
  group: string | null;
  discount: number | null;
};

/**
 * Предзагрузка карточки при наведении на имя гостя: открытие берёт уже начатый
 * запрос, а не ждёт новый. Запись живёт 30 секунд и забирается одним открытием.
 */
const PREFETCH_TTL_MS = 30_000;
const prefetched = new Map<string, { at: number; result: Promise<ActionResult<GuestDetail>> }>();
export function prefetchGuest(actions: GuestCardActions, venueId: string, id: string) {
  const key = `${venueId}:${id}`;
  const hit = prefetched.get(key);
  if (hit && Date.now() - hit.at < PREFETCH_TTL_MS) return;
  const result = actions.loadGuest(venueId, id).catch(
    (): ActionResult<GuestDetail> => ({ ok: false, error: "Не удалось открыть карточку гостя" }),
  );
  prefetched.set(key, { at: Date.now(), result });
}
function takePrefetched(venueId: string, id: string): Promise<ActionResult<GuestDetail>> | null {
  const key = `${venueId}:${id}`;
  const hit = prefetched.get(key);
  prefetched.delete(key);
  return hit && Date.now() - hit.at < PREFETCH_TTL_MS ? hit.result : null;
}
const groupLine = (group: string | null | undefined, discount: number | null | undefined) =>
  `${group ?? "Без группы"}${discount != null ? ` · скидка ${discount}%` : ""}`;

const unwrap = async <T,>(p: Promise<ActionResult<T>>) => unwrapAction(await p);

const dateTime = (v: string) =>
  new Date(v).toLocaleString("ru-RU", {
    dateStyle: "medium",
    timeStyle: "short",
  });
export function guestBirthday(g: Guest) {
  return formatGuestBirthday({
    day: g.data.day ?? null,
    month: g.data.month ?? null,
    year: g.data.year ?? null,
  });
}
/** Пустое значение — один приглушённый «—» (design-system, «Деньги, числа, даты»). */
export const EMPTY = <span className="text-muted-foreground">—</span>;
const show = (v: unknown) =>
  Array.isArray(v)
    ? v.join(", ")
    : typeof v === "boolean"
      ? v
        ? "Да"
        : "Нет"
      : v == null
        ? "—"
        : String(v);

/** Превью как гость для аватара (фото и инициалы). */
function previewGuest(p: GuestPreview): Guest {
  return {
    id: "", revision: 0, qrId: null, legacyId: null, archived: false, createdAt: "", updatedAt: "",
    data: { name: p.name }, photoUrl: p.photoUrl,
  };
}

export function GuestAvatar({ guest, large = false, zoom = false }: {
  guest: Guest;
  large?: boolean;
  /** С фото: наведение и фокус открывают крупное фото (как `PersonAvatar`). */
  zoom?: boolean;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const photo = guest.photoUrl && failed !== guest.photoUrl ? guest.photoUrl : null;
  const circle = (
    <span
      className={cn(
        // Без фото — инициалы на bg-muted, как у людей (PersonAvatar).
        "flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted font-medium text-muted-foreground",
        large ? "size-14 text-base" : "size-9 text-xs",
      )}
    >
      {guest.photoUrl && failed !== guest.photoUrl ? (
        <img
          src={guest.photoUrl}
          alt=""
          className="size-full object-cover"
          onError={() => setFailed(guest.photoUrl ?? null)}
        />
      ) : (
        personInitials(guest.data.name)
      )}
    </span>
  );
  if (!zoom || !photo) return circle;
  return (
    <HoverCard open={open} onOpenChange={setOpen} openDelay={150} closeDelay={80}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          aria-label={`Увеличить фотографию: ${guest.data.name}`}
          aria-expanded={open}
          onClick={() => setOpen(true)}
          // Только фокус с клавиатуры: программный фокус (открыли карточку) фото не раскрывает.
          onFocus={(e) => e.currentTarget.matches(":focus-visible") && setOpen(true)}
          onBlur={() => setOpen(false)}
          className="shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          {circle}
        </button>
      </HoverCardTrigger>
      <HoverCardContent side="bottom" align="start" collisionPadding={16} className="w-80 max-w-[calc(100vw-32px)] p-2">
        <img
          src={photo}
          alt={`Фотография: ${guest.data.name}`}
          className="max-h-[60dvh] w-full rounded-md object-contain"
          width={300}
          height={360}
        />
      </HoverCardContent>
    </HoverCard>
  );
}
export function GuestField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-2 text-sm">
      <span className="font-medium">{label}</span>
      {children}
    </label>
  );
}
function CollapsibleSection({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <DrawerSection
      title={title}
      actions={
        <Button type="button" variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Скрыть" : "Показать"}
        </Button>
      }
    >
      <ExpandPanel open={open}>{children}</ExpandPanel>
    </DrawerSection>
  );
}
/** «Изменённые поля» в истории карточки: кнопка с шевроном и раскрытие. */
function HistoryChanges({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2 text-xs">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 text-muted-foreground transition-colors duration-200 hover:text-foreground"
      >
        <ChevronRight className={cn("motion-chevron size-3.5", open && "rotate-90")} />
        Изменённые поля
      </button>
      <ExpandPanel open={open}>{children}</ExpandPanel>
    </div>
  );
}
/** Заглушка карточки гостя, пока она загружается. */
function GuestCardSkeleton() {
  return (
    <div role="status" aria-label="Загружаем карточку" className="space-y-6">
      {/* Аватар и имя — в шапке панели (из превью или после загрузки), здесь — вкладки и строки. */}
      <Skeleton className="h-9 w-full" />
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="space-y-1.5">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      ))}
    </div>
  );
}
function Value({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] gap-4 border-b py-3 last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 whitespace-pre-wrap break-words">{children && children !== "—" ? children : EMPTY}</span>
    </div>
  );
}
function ListInput({ value, onChange }: { value?: string[]; onChange: (values: string[]) => void }) {
  const [text, setText] = useState(() => value?.join(", ") ?? "");
  return (
    <Input
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(
          e.target.value
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
        );
      }}
    />
  );
}

export type GuestCard = {
  /** Карточка открыта (просмотр, правка или новый гость). */
  open: boolean;
  /** Есть несохранённые правки. */
  dirty: boolean;
  saving: boolean;
  detail: GuestDetail | null;
  /** Прочитать гостя с сервера и открыть его карточку (до ответа — заглушка). */
  /** `preview` — имя, фото и группа из резерва: шапка видна сразу, тело — заглушкой до ответа. */
  openGuest: (id: string, preview?: GuestPreview) => Promise<void>;
  /** Открыть уже прочитанную карточку (гость по ссылке, прочитанный сервером). */
  showGuest: (g: GuestDetail) => void;
  /** Новая карточка гостя. */
  startCreate: () => void;
  /** Закрыть: с несохранёнными правками — сначала спросить. */
  requestClose: () => void;
  /** Закрыть без вопросов. */
  close: () => void;
  title: string;
  titleAccessory?: ReactNode;
  /** Аватар слева от имени (просмотр). */
  titleLeading?: ReactNode;
  /** Под именем: группа и скидка (просмотр). */
  description?: string;
  footer?: ReactNode;
  body: ReactNode;
  /** Окна подтверждений (не сохранять, в архив, восстановить) — положить рядом с панелью. */
  dialogs: ReactNode;
};

export function useGuestCard({
  venueId,
  actions = defaultActions,
  onChanged,
  onClosed,
  onBack,
  allowArchive = true,
}: {
  venueId: string;
  actions?: GuestCardActions;
  /** Карточку сохранили, убрали в архив или восстановили: перечитать то, что её показывает. */
  onChanged?: (change: GuestCardChange, id: string) => void | Promise<void>;
  /** Карточка закрылась. */
  onClosed?: () => void;
  /** Кнопка «Назад» слева в подвале просмотра (карточка открыта поверх другого содержимого панели). */
  onBack?: () => void;
  /** Кнопка «В архив» / «Восстановить» в подвале просмотра. */
  allowArchive?: boolean;
}): GuestCard {
  const { loadGuest, saveGuest, uploadGuestPhoto } = actions;
  const [detail, setDetail] = useState<GuestDetail | null>(null),
    [open, setOpen] = useState(false),
    [editing, setEditing] = useState(false),
    [draft, setDraft] = useState<GuestEditable>({ name: "" }),
    [photoUrl, setPhotoUrl] = useState<string | null>(null),
    [reason, setReason] = useState(""),
    [confirmError, setConfirmError] = useState<string | null>(null),
    [saving, setSaving] = useState(false),
    [historyMore, setHistoryMore] = useState(false),
    [tab, setTab] = useState("details"),
    [confirm, setConfirm] = useState<"close" | "archive" | "restore" | null>(null),
    [preview, setPreview] = useState<GuestPreview | null>(null);
  const request = useRef(crypto.randomUUID()),
    detailSequence = useRef(0),
    file = useRef<HTMLInputElement>(null);
  // Свежие колбэки без пересоздания функций карточки.
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;

  const patch = Object.fromEntries(
    Object.entries(draft).filter(
      ([key, value]) => JSON.stringify(value) !== JSON.stringify(detail?.data[key as keyof GuestEditable]),
    ),
  );
  const dirty =
    editing && (detail ? Object.keys(patch).length > 0 : !!draft.name || Object.keys(draft).length > 1);

  // Показать прочитанную карточку гостя: история — первые 20 записей.
  const present = useCallback((g: GuestDetail) => {
    setHistoryMore(g.history.length > 20);
    setDetail({ ...g, history: g.history.slice(0, 20) });
    setDraft({ name: g.data.name ?? "" });
    setPhotoUrl(g.photoUrl ?? null);
  }, []);
  const openGuest = useCallback(
    async (id: string, nextPreview?: GuestPreview) => {
      const seq = ++detailSequence.current;
      setDetail(null);
      setPreview(nextPreview ?? null);
      setOpen(true);
      setEditing(false);
      setTab("details");
      try {
        const g = await unwrap(takePrefetched(venueId, id) ?? loadGuest(venueId, id));
        if (seq === detailSequence.current) present(g);
      } catch (e) {
        if (seq === detailSequence.current) {
          toast.error(e instanceof Error ? e.message : "Не удалось открыть гостя");
          setOpen(false);
          onClosedRef.current?.();
        }
      }
    },
    [venueId, loadGuest, present],
  );
  const showGuest = useCallback(
    (g: GuestDetail) => {
      detailSequence.current++;
      setEditing(false);
      setTab("details");
      present(g);
      setOpen(true);
    },
    [present],
  );
  // Раз в 4 минуты открытая карточка перечитывается (не во время правки и не на «Истории»).
  useEffect(() => {
    if (!open || !detail || editing || tab === "history") return;
    const id = detail.id;
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void unwrap(loadGuest(venueId, id))
        .then((g) => {
          setHistoryMore(g.history.length > 20);
          setDetail((old) => (old?.id === g.id ? { ...g, history: g.history.slice(0, 20) } : old));
        })
        .catch(() => {});
    }, 240000);
    return () => clearInterval(timer);
  }, [open, detail, editing, tab, venueId, loadGuest]);

  const close = useCallback(() => {
    detailSequence.current++;
    setOpen(false);
    setEditing(false);
    setConfirm(null);
    onClosedRef.current?.();
  }, []);
  const requestClose = () => {
    if (saving) return;
    if (dirty) setConfirm("close");
    else close();
  };
  const startCreate = useCallback(() => {
    detailSequence.current++;
    setDetail(null);
    setDraft({ name: "" });
    setPhotoUrl(null);
    setReason("");
    request.current = crypto.randomUUID();
    setEditing(true);
    setTab("details");
    setOpen(true);
  }, []);

  async function save() {
    setSaving(true);
    try {
      const change: GuestCardChange = detail ? "update" : "create";
      const result = await unwrap(
        saveGuest({
          venue: venueId,
          action: change,
          id: detail?.id ?? null,
          revision: detail?.revision ?? 0,
          request: request.current,
          patch: detail ? patch : draft,
          reason: reason || "Создание карточки гостя",
        }),
      );
      request.current = crypto.randomUUID();
      setEditing(false);
      setReason("");
      const next = await unwrap(loadGuest(venueId, result.id));
      setHistoryMore(next.history.length > 20);
      setDetail({ ...next, history: next.history.slice(0, 20) });
      await onChanged?.(change, result.id);
      toast.success("Карточка сохранена");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось сохранить");
    } finally {
      setSaving(false);
    }
  }
  async function archive() {
    if (!detail || (confirm !== "archive" && confirm !== "restore")) return;
    const change = confirm;
    setSaving(true);
    setConfirmError(null);
    try {
      await unwrap(
        saveGuest({
          venue: venueId,
          action: change,
          id: detail.id,
          revision: detail.revision,
          request: request.current,
          patch: {},
          reason,
        }),
      );
      request.current = crypto.randomUUID();
      close();
      setReason("");
      await onChanged?.(change, detail.id);
      toast.success(change === "archive" ? "Гость в архиве" : "Гость восстановлен");
    } catch (e) {
      // Ошибка остаётся в окне подтверждения, а не уходит в тост.
      setConfirmError(e instanceof Error ? e.message : "Не удалось сохранить");
    } finally {
      setSaving(false);
    }
  }
  async function photoSelected(f: File | undefined) {
    if (!f) return;
    setSaving(true);
    try {
      const form = new FormData();
      form.set("photo", f);
      const result = await unwrap(uploadGuestPhoto(venueId, form));
      setDraft((old) => ({ ...old, photoPath: result.path }));
      setPhotoUrl(result.url);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось загрузить фотографию");
    } finally {
      setSaving(false);
    }
  }
  async function loadEarlier(g: GuestDetail) {
    try {
      const next = await unwrap(loadGuest(venueId, g.id, g.history[g.history.length - 1].id));
      setHistoryMore(next.history.length > 20);
      setDetail((old) =>
        old?.id === next.id ? { ...old, history: [...old.history, ...next.history.slice(0, 20)] } : old,
      );
    } catch {
      toast.error("Не удалось загрузить историю");
    }
  }
  function startEdit(g: GuestDetail) {
    const editable = Object.fromEntries(
      Object.entries(g.data).filter(
        ([k]) =>
          k in guestFields && !["groupId", "groupTitle", "discountPercent", "sourceMissing", "issues"].includes(k),
      ),
    );
    setDraft({ name: "", ...editable } as GuestEditable);
    setPhotoUrl(g.photoUrl ?? null);
    request.current = crypto.randomUUID();
    setReason("");
    setEditing(true);
  }

  const lastVisit = detail?.lastVisit && detail.today ? lastVisitText(detail.lastVisit, detail.today) : null;
  const discarding = confirm === "close";
  // Пока окно уходит, заголовок и значок не меняются на «Восстановить».
  const shownConfirm = useExitValue(confirm);
  const shownDiscarding = shownConfirm === "close";

  // Пока карточка грузится, шапка — из превью (имя, фото, группа из резерва), без пустого «Гость».
  const shownPreview = !editing && !detail ? preview : null;
  const title = editing
    ? detail ? "Редактировать гостя" : "Новый гость"
    : (detail?.data.name ?? shownPreview?.name ?? "Гость");
  const titleAccessory = detail?.archived ? <DrawerStatus label="В архиве" /> : undefined;
  // Шапка просмотра — как у мини-карточки резерва: аватар слева, имя, под ним группа.
  const titleLeading =
    !editing && detail ? (
      <GuestAvatar guest={detail} zoom />
    ) : shownPreview ? (
      <GuestAvatar guest={previewGuest(shownPreview)} zoom />
    ) : undefined;
  const description =
    !editing && detail
      ? groupLine(detail.data.groupTitle, detail.data.discountPercent)
      : shownPreview
        ? groupLine(shownPreview.group, shownPreview.discount)
        : undefined;
  const back = onBack ? (
    <Button variant="ghost" className="mr-auto" disabled={saving} onClick={onBack}>
      <ChevronLeft />
      Назад
    </Button>
  ) : null;

  const footer = editing ? (
    <>
      <Button variant="outline" disabled={saving} onClick={requestClose}>
        Отмена
      </Button>
      <Button
        disabled={saving || !draft.name.trim() || (!detail ? false : !dirty) || (!!detail && !reason.trim())}
        onClick={() => void save()}
      >
        {saving ? "Сохраняем…" : "Сохранить"}
      </Button>
    </>
  ) : detail && (detail.canManage || back) ? (
    <>
      {back}
      {detail.canManage && allowArchive && (
        <Button
          variant="ghost"
          className={back ? undefined : "mr-auto"}
          onClick={() => {
            setReason("");
            setConfirm(detail.archived ? "restore" : "archive");
          }}
        >
          {detail.archived ? <RotateCcw className="size-4" /> : <Archive className="size-4" />}
          {detail.archived ? "Восстановить" : "В архив"}
        </Button>
      )}
      {detail.canManage && !detail.archived && <Button onClick={() => startEdit(detail)}>Редактировать</Button>}
    </>
  ) : back ?? undefined;

  const body = editing ? (
    <fieldset disabled={saving} className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <GuestAvatar
          large
          guest={{
            ...(detail ?? {
              id: "",
              revision: 0,
              qrId: null,
              legacyId: null,
              archived: false,
              createdAt: "",
              updatedAt: "",
            }),
            data: draft,
            photoUrl,
          }}
        />
        <Button variant="outline" disabled={saving} onClick={() => file.current?.click()}>
          <Camera className="size-4" />
          {draft.photoPath ? "Изменить фото" : "Прикрепить фото"}
        </Button>
        {draft.photoPath && (
          <Button
            variant="ghost"
            onClick={() => {
              setDraft((d) => ({ ...d, photoPath: null }));
              setPhotoUrl(null);
            }}
          >
            Убрать фото
          </Button>
        )}
        <input
          ref={file}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(e) => void photoSelected(e.target.files?.[0])}
        />
      </div>
      <GuestField label="Имя гостя">
        <Input value={draft.name} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} maxLength={500} />
      </GuestField>
      <GuestField label="Телефон и другие контакты">
        <Textarea
          value={draft.contacts ?? ""}
          onChange={(e) => setDraft((d) => ({ ...d, contacts: e.target.value || null }))}
          maxLength={4000}
        />
      </GuestField>
      <div className="grid grid-cols-3 gap-3">
        {(["day", "month", "year"] as const).map((key, i) => (
          <GuestField key={key} label={["День", "Месяц", "Год"][i]}>
            <Input
              type="number"
              inputMode="numeric"
              min={key === "year" ? 1900 : 1}
              max={key === "day" ? 31 : key === "month" ? 12 : 2100}
              placeholder="—"
              value={draft[key] ?? ""}
              onChange={(e) =>
                setDraft((d) => ({
                  ...d,
                  [key]: e.target.value ? Number(e.target.value) : null,
                }))
              }
            />
          </GuestField>
        ))}
      </div>
      <p className="-mt-3 text-xs text-muted-foreground">Год рождения можно не указывать.</p>
      {detail?.qrId && (
        <div className="rounded-lg bg-muted/50 p-4 text-sm">
          <span className="text-muted-foreground">Условия Quick Resto</span>
          <div className="mt-1 font-medium">
            {detail.data.groupTitle ?? "Без группы"}
            {detail.data.discountPercent != null ? ` · скидка ${detail.data.discountPercent}%` : ""}
          </div>
        </div>
      )}
      {(["regular", "recognized"] as const).map((key) => (
        <div key={key} className="flex items-center justify-between">
          <Label htmlFor={`guest-${key}`}>{guestFields[key]}</Label>
          <Switch
            id={`guest-${key}`}
            checked={draft[key] === true}
            onCheckedChange={(checked) => setDraft((d) => ({ ...d, [key]: checked }))}
          />
        </div>
      ))}
      <GuestField label="Заметки">
        <Textarea
          rows={4}
          maxLength={4000}
          value={draft.note ?? ""}
          onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value || null }))}
        />
      </GuestField>
      {detail && (
        <GuestField label="Основание изменения">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} />
        </GuestField>
      )}
      <CollapsibleSection title="Предпочтения и подробности">
        <div className="space-y-4">
          {(["instagram", "gender", "sociability", "work", "alcohol", "mobility"] as const).map((key) => (
            <GuestField key={key} label={guestFields[key]}>
              <Input
                value={draft[key] ?? ""}
                maxLength={4000}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    [key]: e.target.value || null,
                  }))
                }
              />
            </GuestField>
          ))}
          {(["personality", "hobbies", "channels", "benefits"] as const).map((key) => (
            <GuestField key={key} label={guestFields[key]}>
              <ListInput value={draft[key]} onChange={(values) => setDraft((d) => ({ ...d, [key]: values }))} />
            </GuestField>
          ))}
        </div>
      </CollapsibleSection>
    </fieldset>
  ) : detail ? (
    <>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="details">Детали</TabsTrigger>
          <TabsTrigger value="history">История</TabsTrigger>
        </TabsList>
        <TabsContent value="details" className="mt-5 text-sm">
          {lastVisit && <Value label="Последний визит">{lastVisit}</Value>}
          <Value label="День рождения">{guestBirthday(detail)}</Value>
          <Value label="Постоянный гость">
            {detail.data.regular == null ? "Не указан" : show(detail.data.regular)}
          </Value>
          {detail.canDetails &&
            Object.entries(guestFields)
              .filter(
                ([k]) =>
                  ![
                    "name",
                    "day",
                    "month",
                    "year",
                    "groupTitle",
                    "groupId",
                    "discountPercent",
                    "regular",
                    "photoPath",
                    "issues",
                    "sourceMissing",
                  ].includes(k) && detail.data[k as keyof GuestEditable] != null,
              )
              .map(([k, l]) => (
                <Value key={k} label={l}>
                  {show(detail.data[k as keyof GuestEditable])}
                </Value>
              ))}
          {!detail.canDetails && (
            <p className="mt-4 text-muted-foreground">
              Контакты и предпочтения доступны с правом просмотра подробностей гостей.
            </p>
          )}
          {detail.data.issues?.map((i) => (
            <p key={i} className="mt-4 text-muted-foreground">
              {i}
            </p>
          ))}
          {detail.data.sourceMissing && (
            <p className="mt-4 text-muted-foreground">
              Гостя нет в текущем полном списке Quick Resto. Карточка сохранена.
            </p>
          )}
        </TabsContent>
        <TabsContent value="history" className="mt-5">
          <DrawerTimeline>
            {detail.history.map((h, index) => (
              <DrawerTimelineItem
                key={h.id}
                last={index === detail.history.length - 1}
                avatar={<DrawerAvatar name={h.actor_name} />}
                title={guestHistoryActions[h.action] ?? "Карточка обновлена"}
                meta={`${h.actor_name} · ${dateTime(h.created_at)}`}
              >
                {h.reason && <p className="text-muted-foreground">{h.reason}</p>}
                {h.before_data && (
                  <HistoryChanges>
                    <div className="mt-3 space-y-1">
                      {Object.keys({ ...h.before_data, ...h.after_data })
                        .filter(
                          (k) =>
                            JSON.stringify(h.before_data?.[k as keyof GuestEditable]) !==
                            JSON.stringify(h.after_data?.[k as keyof GuestEditable]),
                        )
                        .map((k) => (
                          <p key={k} className="break-words">
                            <span className="text-muted-foreground">{guestFields[k] ?? "Сведения"}: </span>
                            {k === "photoPath"
                              ? "Фотография изменена"
                              : `${show(h.before_data?.[k as keyof GuestEditable])} → ${show(h.after_data?.[k as keyof GuestEditable])}`}
                          </p>
                        ))}
                    </div>
                  </HistoryChanges>
                )}
              </DrawerTimelineItem>
            ))}
          </DrawerTimeline>
          {historyMore && (
            <Button variant="outline" className="mt-4 w-full" onClick={() => void loadEarlier(detail)}>
              Ранее
            </Button>
          )}
        </TabsContent>
      </Tabs>
    </>
  ) : (
    <GuestCardSkeleton />
  );

  const dialogs = (
    <ConfirmDialog
      open={!!confirm}
      onOpenChange={(o) => {
        if (!o) {
          setConfirm(null);
          setConfirmError(null);
        }
      }}
      title={
        shownDiscarding
          ? "Не сохранять изменения?"
          : shownConfirm === "archive"
            ? "Переместить гостя в архив?"
            : "Восстановить гостя?"
      }
      description={shownDiscarding ? "Внесённые изменения будут потеряны." : undefined}
      confirmLabel={shownDiscarding ? "Не сохранять" : shownConfirm === "archive" ? "В архив" : "Восстановить"}
      pendingLabel="Сохраняем…"
      cancelLabel={shownDiscarding ? "Продолжить редактирование" : undefined}
      destructive={shownDiscarding}
      tone={shownConfirm === "archive" ? "warning" : undefined}
      icon={shownDiscarding ? Undo2 : shownConfirm === "archive" ? Archive : ArchiveRestore}
      busy={saving}
      confirmDisabled={!discarding && !reason.trim()}
      error={confirmError}
      onConfirm={() => (discarding ? close() : void archive())}
    >
      {!shownDiscarding && (
        <GuestField label="Основание">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} />
        </GuestField>
      )}
    </ConfirmDialog>
  );

  return {
    open,
    dirty,
    saving,
    detail,
    openGuest,
    showGuest,
    startCreate,
    requestClose,
    close,
    title,
    titleAccessory,
    titleLeading,
    description,
    footer,
    body,
    dialogs,
  };
}
