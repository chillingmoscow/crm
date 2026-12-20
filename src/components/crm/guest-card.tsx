"use client";
/* eslint-disable @next/next/no-img-element -- Фото гостя — приватный постоянный адрес `/api/media` с кэшем браузера; оптимизатор картинок его не берёт. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Archive, ArchiveRestore, Camera, ChevronLeft, ChevronRight, RotateCcw, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { ExpandPanel } from "@/components/shared/overview-toggle";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { DrawerAvatar, DrawerStatus, DrawerTimeline, DrawerTimelineItem } from "@/components/ui/drawer-blocks";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useExitValue } from "@/hooks/use-exit-value";
import { GuestDetails } from "./guest-details";
import { GuestForm } from "./guest-form";
import { unwrapAction, type ActionResult } from "@/lib/actions/result";
import { personInitials } from "@/lib/format/initials";
import { formatGuestBirthday } from "@/lib/guests/source";
import { guestFields, guestHistoryActions, type Guest, type GuestDetail, type GuestEditable, type GuestNote } from "@/lib/guests/types";
import { randomUuid } from "@/lib/hall/uuid";
import { deploySafe, useDeployDraft, useRestoredDraft } from "@/lib/deploy/client";
import { applyDraftChanges, draftChanges } from "@/lib/deploy/draft-patch";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import { cn } from "@/lib/utils";
import {
  findGuests as findGuestsAction,
  guestFriendCommand as guestFriendCommandAction,
  guestNoteCommand as guestNoteCommandAction,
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
  guestNoteCommand: typeof guestNoteCommandAction;
  guestFriendCommand: typeof guestFriendCommandAction;
  findGuests: typeof findGuestsAction;
};

/** Поля карточки, которые правятся в форме (с чего начинается правка). */
function editableOf(g: GuestDetail): GuestEditable {
  const editable = Object.fromEntries(
    Object.entries(g.data).filter(
      ([k]) =>
        (k in guestFields || k === "logins" || k === "faceId" || k === "cars") &&
        !["groupId", "groupTitle", "discountPercent", "sourceMissing", "issues"].includes(k),
    ),
  );
  return { name: "", ...editable } as GuestEditable;
}

// Пишущие действия — `deploySafe`: сбой из-за выкатки перезагружает страницу, карточка
// в правке возвращается с черновиком (src/lib/deploy/client.ts).
const defaultActions: GuestCardActions = {
  loadGuest: loadGuestAction,
  saveGuest: deploySafe(saveGuestAction),
  uploadGuestPhoto: uploadGuestPhotoAction,
  guestNoteCommand: deploySafe(guestNoteCommandAction),
  guestFriendCommand: deploySafe(guestFriendCommandAction),
  findGuests: findGuestsAction,
};

export type GuestCardChange = "create" | "update" | "archive" | "restore";

/** Основание правки карточки — системное: форма его не спрашивает (журнал карточки его хранит). */
const EDIT_REASON = "Изменено в карточке гостя";
const CREATE_REASON = "Создание карточки гостя";
const SYSTEM_REASONS = new Set([EDIT_REASON, CREATE_REASON]);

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
  // Неудачную предзагрузку не держим: открытие пойдёт за карточкой заново.
  void result.then((r) => {
    if (!r.ok && prefetched.get(key)?.result === result) prefetched.delete(key);
  });
}
/**
 * Забыть предзагруженные карточки: после любой команды, которая меняет гостя (правка
 * карточки, команды резерва — посадка, привязка гостя, номер в карточку), открытие
 * должно прочитать свежую карточку.
 */
export function forgetPrefetchedGuests() {
  prefetched.clear();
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
/** Прочерк пустого значения. `data-empty`: в карточках списка на телефоне такая строка
 *  скрывается (data-table.module.css, `.cardFields`), в таблице прочерк остаётся. */
export const EMPTY = <span data-empty className="text-muted-foreground">—</span>;
const LOGIN_LABEL: Record<string, string> = { telegram: "Telegram", whatsapp: "WhatsApp", instagram: "Instagram" };
const show = (v: unknown): string =>
  Array.isArray(v)
    ? v
        .map((x) =>
          x && typeof x === "object" && "kind" in x && "value" in x
            ? `${LOGIN_LABEL[String((x as { kind: unknown }).kind)] ?? ""}: ${String((x as { value: unknown }).value)}`
            : String(x),
        )
        .join(", ")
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
    id: "", revision: 0, qrId: null, legacyId: null, archived: false, createdAt: "", updatedAt: "", since: "",
    data: { name: p.name }, photoUrl: p.photoUrl,
  };
}

export function GuestAvatar({ guest, large = false, zoom = false }: {
  /** Нужны только имя и фото: превью и строка списка — не полная карточка гостя. */
  guest: Pick<Guest, "photoUrl"> & { data: Pick<Guest["data"], "name"> };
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
      <HoverCardContent
        side="bottom"
        align="start"
        collisionPadding={16}
        // Курсор сквозь фото: иначе проход по закрывающемуся фото открывал его снова (мигание).
        className="pointer-events-none w-80 max-w-[calc(100vw-32px)] p-2"
      >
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
  canBenefitsNew = false,
  draftForm,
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
  /** Новый гость: можно ли задать «Исключения из правил» (только владелец). */
  canBenefitsNew?: boolean;
  /**
   * Имя черновика правки (безопасная выкатка): пока карточка в правке, введённое
   * лежит в sessionStorage; если страница перезагрузилась на новую версию,
   * правка откроется снова с плашкой «Приложение обновилось…». Без имени — нет.
   */
  draftForm?: string;
}): GuestCard {
  const { loadGuest, saveGuest, uploadGuestPhoto, guestNoteCommand, guestFriendCommand, findGuests } = actions;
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
    [preview, setPreview] = useState<GuestPreview | null>(null),
    // Ошибка у поля формы (недописанный телефон, нет имени, нет такой даты).
    [formInvalid, setFormInvalid] = useState(false);
  const request = useRef(randomUuid()),
    detailSequence = useRef(0),
    file = useRef<HTMLInputElement>(null);
  // Свежие колбэки без пересоздания функций карточки.
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;

  // Черновик правки на время выкатки: ключ запроса — с ним, повтор не создаст второго гостя.
  // Только изменённые поля (и фото, если его меняли): после перезагрузки они ложатся
  // поверх свежей карточки — правки коллег за время выкатки не откатываются.
  type CardDraft = { id: string | null; changes: Partial<GuestEditable>; request: string; photo?: { url: string | null } };
  const photoChanged = (photoUrl ?? null) !== (detail?.photoUrl ?? null);
  useDeployDraft(draftForm ?? "", !!draftForm && open && editing, {
    id: detail?.id ?? null,
    changes: draftChanges<GuestEditable>(detail?.data as Partial<GuestEditable> | undefined, draft),
    request: request.current,
    ...(photoChanged ? { photo: { url: photoUrl } } : {}),
  } satisfies CardDraft);
  const [restoredDraft, dropRestored] = useRestoredDraft<CardDraft>(draftForm ?? "");
  const [restoredBanner, setRestoredBanner] = useState(false);
  useEffect(() => {
    if (!draftForm || !restoredDraft) return;
    const d = restoredDraft;
    dropRestored();
    const reopen = (g: GuestDetail | null) => {
      if (g) present(g);
      else setDetail(null);
      setDraft(applyDraftChanges(g ? editableOf(g) : ({ name: "" } as GuestEditable), d.changes ?? {}));
      if (d.photo) setPhotoUrl(d.photo.url);
      request.current = d.request;
      setReason("");
      setTab("details");
      setEditing(true);
      setOpen(true);
      setRestoredBanner(true);
    };
    if (!d.id) {
      detailSequence.current++;
      reopen(null);
      return;
    }
    const seq = ++detailSequence.current;
    void unwrap(loadGuest(venueId, d.id))
      .then((g) => {
        if (seq === detailSequence.current) reopen(g);
      })
      .catch(() => toast.error("Не удалось открыть гостя после обновления приложения"));
  }, [draftForm, restoredDraft, dropRestored, venueId, loadGuest]); // eslint-disable-line react-hooks/exhaustive-deps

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
    setRestoredBanner(false);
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
    request.current = randomUuid();
    setRestoredBanner(false);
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
          // Основание в форме не спрашиваем: в журнал карточки уходит системное.
          reason: detail ? EDIT_REASON : CREATE_REASON,
        }),
      );
      request.current = randomUuid();
      forgetPrefetchedGuests();
      setEditing(false);
      setRestoredBanner(false);
      setReason("");
      const next = await unwrap(loadGuest(venueId, result.id));
      setHistoryMore(next.history.length > 20);
      setDetail({ ...next, history: next.history.slice(0, 20) });
      await onChanged?.(change, result.id);
      // Гость уже был создан до обновления приложения (повтор с тем же ключом): второго нет.
      if (result.repeated) toast.info("Гость уже был сохранён до обновления приложения — проверьте карточку");
      else toast.success("Карточка сохранена");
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
      request.current = randomUuid();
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
  // Заметки и знакомые пишутся сразу (не через «Редактировать»); после записи карточка
  // перечитывается действием, а «Резервы» — через onChanged (знакомые видны в зале).
  async function reload(id: string) {
    const next = await unwrap(loadGuest(venueId, id));
    setHistoryMore(next.history.length > 20);
    setDetail((old) => (old?.id === next.id ? { ...next, history: next.history.slice(0, 20) } : old));
  }
  async function addNote(g: GuestDetail, body: string, id: string): Promise<boolean> {
    try {
      await unwrap(guestNoteCommand({ venue: venueId, action: "add", id, guest: g.id, body }));
      await reload(g.id);
      await onChanged?.("update", g.id);
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось сохранить заметку");
      return false;
    }
  }
  async function deleteNote(g: GuestDetail, noteId: string) {
    try {
      await unwrap(guestNoteCommand({ venue: venueId, action: "delete", id: noteId, guest: g.id }));
      await reload(g.id);
      await onChanged?.("update", g.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось удалить заметку");
    }
  }
  async function friend(g: GuestDetail, action: "add" | "remove", friendId: string) {
    try {
      await unwrap(guestFriendCommand({ venue: venueId, action, guest: g.id, friend: friendId }));
      await reload(g.id);
      await onChanged?.("update", g.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось сохранить знакомство");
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
    setDraft(editableOf(g));
    setPhotoUrl(g.photoUrl ?? null);
    request.current = randomUuid();
    setReason("");
    setRestoredBanner(false);
    setEditing(true);
  }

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
        disabled={saving || formInvalid || !draft.name.trim() || (!detail ? false : !dirty)}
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

  // История карточки вместе с заметками сотрудников — по времени, новые сверху. Пока
  // загружена не вся история, заметки старше последней строки ждут кнопки «Ранее».
  const oldest = detail?.history.at(-1)?.created_at;
  const timeline: ({ kind: "history"; at: string; h: GuestDetail["history"][number] } | { kind: "note"; at: string; note: GuestNote })[] = detail
    ? [
        ...detail.history.map((h) => ({ kind: "history" as const, at: h.created_at, h })),
        ...(detail.notes ?? [])
          .filter((n) => !historyMore || !oldest || n.createdAt >= oldest)
          .map((note) => ({ kind: "note" as const, at: note.createdAt, note })),
      ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    : [];
  const photoRow = (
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
              since: "",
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
  );
  const body = editing ? (
    <fieldset disabled={saving} className="flex flex-col gap-5">
      {restoredBanner && (
        <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[13px]">
          {RESTORED_TEXT}
        </p>
      )}
      <GuestForm
        draft={draft}
        setDraft={setDraft}
        isNew={!detail}
        canBenefits={detail ? detail.canBenefits === true : canBenefitsNew}
        photo={photoRow}
        onInvalidChange={setFormInvalid}
      />
    </fieldset>
  ) : detail ? (
    <>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="details">Детали</TabsTrigger>
          <TabsTrigger value="history">История</TabsTrigger>
        </TabsList>
        <TabsContent value="details" className="mt-5">
          <GuestDetails
            detail={detail}
            onAddNote={(body, id) => addNote(detail, body, id)}
            onDeleteNote={(n) => deleteNote(detail, n.id)}
            onAddFriend={(f) => friend(detail, "add", f.id)}
            onRemoveFriend={(f) => friend(detail, "remove", f.id)}
            findGuests={async (q) => unwrap(findGuests(venueId, q))}
          />
        </TabsContent>
        <TabsContent value="history" className="mt-5">
          <DrawerTimeline>
            {timeline.map((item, index) =>
              item.kind === "note" ? (
                <DrawerTimelineItem
                  key={`n${item.note.id}`}
                  last={index === timeline.length - 1}
                  avatar={<DrawerAvatar name={item.note.author} />}
                  title={item.note.reservationId ? "Заметка о визите" : "Заметка о госте"}
                  meta={`${item.note.author} · ${dateTime(item.note.createdAt)}`}
                >
                  <p className="whitespace-pre-wrap break-words text-muted-foreground">{item.note.body}</p>
                </DrawerTimelineItem>
              ) : (
              <DrawerTimelineItem
                key={item.h.id}
                last={index === timeline.length - 1}
                avatar={<DrawerAvatar name={item.h.actor_name} />}
                title={guestHistoryActions[item.h.action] ?? "Карточка обновлена"}
                meta={`${item.h.actor_name} · ${dateTime(item.h.created_at)}`}
              >
                {item.h.reason && !SYSTEM_REASONS.has(item.h.reason) && <p className="text-muted-foreground">{item.h.reason}</p>}
                {item.h.before_data && (
                  <HistoryChanges>
                    <div className="mt-3 space-y-1">
                      {Object.keys({ ...item.h.before_data, ...item.h.after_data })
                        .filter(
                          (k) =>
                            JSON.stringify(item.h.before_data?.[k as keyof GuestEditable]) !==
                            JSON.stringify(item.h.after_data?.[k as keyof GuestEditable]),
                        )
                        .map((k) => (
                          <p key={k} className="break-words">
                            <span className="text-muted-foreground">{guestFields[k] ?? "Сведения"}: </span>
                            {k === "photoPath"
                              ? "Фотография изменена"
                              : `${show(item.h.before_data?.[k as keyof GuestEditable])} → ${show(item.h.after_data?.[k as keyof GuestEditable])}`}
                          </p>
                        ))}
                    </div>
                  </HistoryChanges>
                )}
              </DrawerTimelineItem>
              ),
            )}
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
