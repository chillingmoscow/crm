"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Archive, ArchiveRestore, BellOff, BellRing, CalendarPlus, Camera, Combine, Gem, Lock, ScanFace, Send, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { ProfilePageFrame } from "@/components/shared/page-frame";
import { ProfileHeader } from "@/components/shared/profile-header";
import { ProfileSection } from "@/components/shared/profile-section";
import { ProfileDangerAction } from "@/components/shared/profile-danger-zone";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { useSaveSection } from "@/components/shared/save-bar";
import { forgetPrefetchedGuests, GuestAvatar } from "@/components/crm/guest-card";
import { GuestDetails } from "@/components/crm/guest-details";
import { GuestForm, type GuestFormSection, type GuestGameSuggestions } from "@/components/crm/guest-form";
import { GuestFriendsEditor, GuestNoteComposer, GuestNotesFeed } from "@/components/crm/guest-notes";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { StatusBadge } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import { ProfileTabsList, Tabs, TabsContent, TabsTrigger } from "@/components/ui/tabs";
import { unwrapAction, type ActionResult } from "@/lib/actions/result";
import { useExitValue } from "@/hooks/use-exit-value";
import { formatPhoneDisplay } from "@/lib/format/phone";
import { splitContacts } from "@/lib/guests/options";
import { birthdayBadge, daysUntilBirthday } from "@/lib/guests/card";
import { guestFields, type GuestDetail, type GuestEditable } from "@/lib/guests/types";
import { summarizeVisits, type GuestVisits } from "@/lib/guests/visits";
import type { GuestPortrait } from "@/lib/guests/portrait";
import type { GuestBotProfile } from "@/lib/guests/bot-profile";
import { randomUuid } from "@/lib/hall/uuid";
import {
  findGuests as findGuestsAction,
  guestContactCommand as guestContactCommandRaw,
  guestFriendCommand as guestFriendCommandAction,
  guestNoteCommand as guestNoteCommandAction,
  loadGuest as loadGuestAction,
  loadGuestBotProfile as loadGuestBotProfileAction,
  loadGuestGameSuggestions as loadGuestGameSuggestionsAction,
  loadGuestPortrait as loadGuestPortraitAction,
  loadGuestVisits as loadGuestVisitsAction,
  mergeGuests as mergeGuestsAction,
  removeGuestNotionPref as removeGuestNotionPrefAction,
  saveGuest as saveGuestActionRaw,
  uploadGuestPhoto as uploadGuestPhotoAction,
} from "../../actions";
import { deploySafe, useDeployDraft, useRestoredDraft } from "@/lib/deploy/client";
import { applyDraftChanges } from "@/lib/deploy/draft-patch";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import { GuestStatusBadge } from "@/components/crm/guest-status-badge";
import { GuestStatusHelp } from "@/components/crm/guest-status-help";
import { guestStatus, guestStatusSinceText } from "@/lib/guests/status";
import { GuestAside } from "./guest-aside";
import { GuestHistoryTab } from "./guest-history-tab";
import { GuestMergeDialog } from "./guest-merge-dialog";
import { GuestPreferencesTab } from "./guest-preferences-tab";
import { GuestVisitsTab } from "./guest-visits-tab";

const unwrap = async <T,>(p: Promise<ActionResult<T>>) => unwrapAction(await p);
// Сбой из-за выкатки — перезагрузка с черновиком правки (src/lib/deploy/client.ts).
const saveGuestAction = deploySafe(saveGuestActionRaw);
const guestContactCommand = deploySafe(guestContactCommandRaw);

export type GuestTab = "main" | "about" | "preferences" | "visits" | "history" | "danger";

/** Разделы формы по вкладкам: «Основное» — кто это и как связаться, «О госте» — анкета. */
const MAIN_SECTIONS: GuestFormSection[] = ["main", "contacts", "cars", "marks", "benefits"];
const ABOUT_SECTIONS: GuestFormSection[] = ["about"];
const GAMES_SECTIONS: GuestFormSection[] = ["games"];
const noop = () => {};

/** Основание правки — системное, как в общей карточке гостя: форма его не спрашивает. */
const EDIT_REASON = "Изменено в карточке гостя";
const HISTORY_PAGE = 20;

/** То же, что правит общая форма (`useGuestCard.startEdit`): поля анкеты, мессенджеры, Face ID, машины. */
function draftOf(g: GuestDetail): GuestEditable {
  const editable = Object.fromEntries(
    Object.entries(g.data).filter(
      ([k]) =>
        (k in guestFields || k === "logins" || k === "faceId" || k === "cars") &&
        !["groupId", "groupTitle", "discountPercent", "sourceMissing", "issues"].includes(k),
    ),
  );
  return { name: "", ...editable } as GuestEditable;
}

function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function GuestPage({
  initial,
  venueId,
  visits: initialVisits,
  visitsError: initialVisitsError,
  portrait: initialPortrait,
  portraitError: initialPortraitError,
  bot: initialBot,
  botError: initialBotError,
  canBook,
  initialTab,
}: {
  initial: GuestDetail;
  venueId: string;
  visits: GuestVisits | null;
  visitsError: string | null;
  /** Портрет по чекам и резервам; null с `portraitError` — не загрузился. */
  portrait: GuestPortrait | null;
  portraitError: string | null;
  /** Предпочтения из Telegram-бота; null без `botError` — снимка нет или нет права на подробности. */
  bot: GuestBotProfile | null;
  botError: string | null;
  canBook: boolean;
  initialTab: GuestTab;
}) {
  const [guest, setGuest] = useState<GuestDetail>(() => ({
    ...initial,
    history: initial.history.slice(0, HISTORY_PAGE),
  }));
  const [historyMore, setHistoryMore] = useState(initial.history.length > HISTORY_PAGE);
  // Визиты — в состоянии: объединение меняет их состав, и страница перечитывает их
  // действием сама (серверный рендер при открытии их больше не обновит).
  const [visits, setVisits] = useState<GuestVisits | null>(initialVisits);
  const [visitsError, setVisitsError] = useState<string | null>(initialVisitsError);
  // Портрет — так же: объединение меняет чеки и резервы гостя.
  const [portrait, setPortrait] = useState<GuestPortrait | null>(initialPortrait);
  const [portraitError, setPortraitError] = useState<string | null>(initialPortraitError);
  // Снимок бота — так же: объединение переносит его к оставшемуся гостю.
  const [bot, setBot] = useState<GuestBotProfile | null>(initialBot);
  const [botError, setBotError] = useState<string | null>(initialBotError);
  const [loadingMore, setLoadingMore] = useState(false);
  const [draft, setDraft] = useState<GuestEditable>(() => draftOf(initial));
  // Форма держит имя и фамилию у себя: после «Отменить» и сохранения она собирается заново.
  const [formKey, setFormKey] = useState(0);
  const [formInvalid, setFormInvalid] = useState(false);
  const [photoUrl, setPhotoUrl] = useState<string | null>(initial.photoUrl ?? null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [tab, setTab] = useState<GuestTab>(initialTab);
  const [confirm, setConfirm] = useState<"archive" | "restore" | null>(null);
  const [confirmReason, setConfirmReason] = useState("");
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const shownConfirm = useExitValue(confirm);
  const request = useRef(randomUuid());
  const file = useRef<HTMLInputElement>(null);
  // Номер последнего перечитывания: ответ более раннего, пришедший позже, не затирает свежий.
  // Сброс формы, который просило перечитывание-предшественник, выполняет последнее.
  const reloadSeq = useRef(0);
  const resetPending = useRef(false);
  const [gameSuggestions, setGameSuggestions] = useState<GuestGameSuggestions | undefined>();
  const [mergeOpen, setMergeOpen] = useState(false);
  // Снятие «Не беспокоить» (миграция 500): ключ запроса — на открытое подтверждение.
  const [dndClear, setDndClear] = useState<string | null>(null);
  const [dndBusy, setDndBusy] = useState(false);
  const [dndError, setDndError] = useState<string | null>(null);
  const router = useRouter();

  const canEdit = guest.canManage && !guest.archived;
  const canEditGames = canEdit && guest.canDetails;

  // Подсказки для «Игр» — при каждом открытии «Предпочтений»: другие сотрудники могли
  // добавить новые варианты. Не загрузились — можно выбрать записанное и добавить своё.
  useEffect(() => {
    if (tab !== "preferences" || !canEditGames) return;
    let live = true;
    loadGuestGameSuggestionsAction(venueId)
      .then((r) => {
        if (live && r.ok) setGameSuggestions(r.data);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [tab, canEditGames, venueId]);
  const base = useMemo(() => draftOf(guest), [guest]);
  const patch = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(draft).filter(
          ([k, v]) => JSON.stringify(v ?? null) !== JSON.stringify(base[k as keyof GuestEditable] ?? null),
        ),
      ),
    [base, draft],
  );
  const dirty = canEdit && Object.keys(patch).length > 0;

  // Черновик правки на время выкатки: несохранённое переживает перезагрузку на новую
  // версию, ключ запроса — с ним. Сохранять заново — человеку (плашка над формой).
  // Только изменённые поля (`patch` — разница с карточкой): после перезагрузки они
  // ложатся поверх свежей карточки, правки коллег за время выкатки не откатываются.
  type PageDraft = { guestId: string; changes: Partial<GuestEditable>; photo?: { url: string | null }; request: string };
  const photoChanged = (photoUrl ?? null) !== (guest.photoUrl ?? null);
  useDeployDraft("guest.page", dirty, {
    guestId: guest.id,
    changes: patch as Partial<GuestEditable>,
    ...(photoChanged ? { photo: { url: photoUrl } } : {}),
    request: request.current,
  } satisfies PageDraft);
  const [restoredDraft, dropRestored] = useRestoredDraft<PageDraft>("guest.page");
  const [restoredBanner, setRestoredBanner] = useState(false);
  useEffect(() => {
    if (!restoredDraft) return;
    dropRestored();
    if (restoredDraft.guestId !== guest.id || !restoredDraft.changes) return;
    setDraft(applyDraftChanges(base, restoredDraft.changes));
    if (restoredDraft.photo) setPhotoUrl(restoredDraft.photo.url);
    request.current = restoredDraft.request;
    setFormKey((k) => k + 1);
    setRestoredBanner(true);
  }, [restoredDraft, dropRestored, guest.id, base]);
  useEffect(() => {
    if (!dirty) setRestoredBanner(false);
  }, [dirty]);

  const summary = useMemo(
    () => (visits?.canView ? summarizeVisits(visits.visits, visits.today) : null),
    [visits],
  );
  const today = visits?.today ?? guest.today ?? localToday();
  const birthday = birthdayBadge(daysUntilBirthday(guest.data.day, guest.data.month, today));
  // Статус по визитам в этом заведении и с какого дня он такой («с 12 ноя»), если известно.
  const status = guestStatus(guest.status);
  const statusSince = status ? guestStatusSinceText(guest.statusSince, today) : null;
  const bookHref = canBook && !guest.archived ? `/crm/hall?create=reservation&guest=${guest.id}` : null;

  /**
   * Свежая карточка — серверным действием в состояние (CLAUDE.md, «Запись адреса…»).
   * `withVisits` — перечитать и визиты с портретом: их состав меняет только объединение.
   */
  const reload = useCallback(
    async (resetForm: boolean, withVisits = false) => {
      // Гость изменился: карточки, предзагруженные «Резервами» при наведении, уже старые.
      forgetPrefetchedGuests();
      const seq = ++reloadSeq.current;
      if (resetForm) resetPending.current = true;
      let next: GuestDetail;
      let nextVisits: ActionResult<GuestVisits> | null;
      let nextPortrait: ActionResult<GuestPortrait> | null;
      let nextBot: ActionResult<GuestBotProfile | null> | null;
      try {
        [next, nextVisits, nextPortrait, nextBot] = await Promise.all([
          unwrap(loadGuestAction(venueId, guest.id)),
          withVisits ? loadGuestVisitsAction(venueId, guest.id).catch(() => null) : Promise.resolve(null),
          withVisits ? loadGuestPortraitAction(venueId, guest.id).catch(() => null) : Promise.resolve(null),
          withVisits ? loadGuestBotProfileAction(venueId, guest.id).catch(() => null) : Promise.resolve(null),
        ]);
      } catch (e) {
        // Не перечитали — сброс формы не переносится на следующее перечитывание (там уже новые правки).
        if (seq === reloadSeq.current) resetPending.current = false;
        throw e;
      }
      if (seq !== reloadSeq.current) return next;
      if (nextVisits) {
        if (nextVisits.ok) {
          setVisits(nextVisits.data);
          setVisitsError(null);
        } else setVisitsError(nextVisits.error);
      }
      if (nextPortrait) {
        if (nextPortrait.ok) {
          setPortrait(nextPortrait.data);
          setPortraitError(null);
        } else setPortraitError(nextPortrait.error);
      }
      if (nextBot) {
        if (nextBot.ok) {
          setBot(nextBot.data);
          setBotError(null);
        } else setBotError(nextBot.error);
      }
      setHistoryMore(next.history.length > HISTORY_PAGE);
      setGuest({ ...next, history: next.history.slice(0, HISTORY_PAGE) });
      if (resetPending.current) {
        resetPending.current = false;
        setDraft(draftOf(next));
        setPhotoUrl(next.photoUrl ?? null);
        setFormKey((k) => k + 1);
      }
      return next;
    },
    [venueId, guest.id],
  );

  async function save(): Promise<boolean> {
    setSaving(true);
    try {
      await unwrap(
        saveGuestAction({
          venue: venueId,
          action: "update",
          id: guest.id,
          revision: guest.revision,
          request: request.current,
          patch,
          reason: EDIT_REASON,
        }),
      );
      request.current = randomUuid();
      try {
        await reload(true);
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
    setFormKey((k) => k + 1);
  }

  const bar = useSaveSection({
    dirty,
    saving,
    save,
    reset,
    blocked: !draft.name?.trim() ? "Укажите имя гостя" : formInvalid ? "Проверьте поля, отмеченные красным" : null,
  });

  async function photoSelected(f: File | undefined) {
    if (!f) return;
    setUploading(true);
    try {
      const form = new FormData();
      form.set("photo", f);
      const result = await unwrap(uploadGuestPhotoAction(venueId, form));
      setDraft((d) => ({ ...d, photoPath: result.path }));
      setPhotoUrl(result.url);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось загрузить фотографию");
    } finally {
      setUploading(false);
      if (file.current) file.current.value = "";
    }
  }

  // Заметки и знакомые пишутся сразу, без полосы сохранения; правки формы при этом не теряются.
  async function addNote(body: string): Promise<boolean> {
    try {
      await unwrap(guestNoteCommandAction({ venue: venueId, action: "add", id: randomUuid(), guest: guest.id, body }));
      await reload(false);
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось сохранить заметку");
      return false;
    }
  }
  async function deleteNote(noteId: string) {
    try {
      await unwrap(guestNoteCommandAction({ venue: venueId, action: "delete", id: noteId, guest: guest.id }));
      await reload(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось удалить заметку");
    }
  }
  async function friend(action: "add" | "remove", friendId: string) {
    try {
      await unwrap(guestFriendCommandAction({ venue: venueId, action, guest: guest.id, friend: friendId }));
      await reload(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось сохранить знакомство");
    }
  }
  const findGuests = async (q: string) => unwrap(findGuestsAction(venueId, q));
  // Отметки «Из Notion» убираются сразу; ревизия гостя не меняется, правки формы не теряются.
  async function removeNotion(key: string, value: string | null) {
    let removed: number;
    try {
      ({ removed } = await unwrap(removeGuestNotionPrefAction({ venue: venueId, guest: guest.id, key, value })));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось убрать отметку");
      return;
    }
    // 0 — отметку уже убрал кто-то другой (на экране она была старой): карточка всё равно перечитывается.
    if (removed === 0) toast.info(value === null ? "Отметки уже убраны" : "Отметка уже убрана");
    else toast.success(value === null ? "Отметки убраны" : "Отметка убрана");
    try {
      await reload(false);
    } catch {
      toast.error("Убрали, но не удалось обновить карточку. Обновите страницу");
    }
  }

  async function changeArchive() {
    if (!confirm) return;
    setConfirmBusy(true);
    setConfirmError(null);
    try {
      await unwrap(
        saveGuestAction({
          venue: venueId,
          action: confirm,
          id: guest.id,
          revision: guest.revision,
          request: request.current,
          patch: {},
          reason: confirmReason.trim(),
        }),
      );
      request.current = randomUuid();
      const done = confirm;
      setConfirm(null);
      setConfirmReason("");
      toast.success(done === "archive" ? "Гость в архиве" : "Гость восстановлен");
      try {
        await reload(true);
      } catch {
        toast.error("Не удалось обновить карточку. Обновите страницу");
      }
    } catch (e) {
      setConfirmError(e instanceof Error ? e.message : "Не удалось сохранить");
    } finally {
      setConfirmBusy(false);
    }
  }

  async function clearDnd() {
    if (!dndClear || dndBusy) return;
    setDndBusy(true);
    setDndError(null);
    try {
      await unwrap(guestContactCommand({ venue: venueId, action: "dnd_clear", guest: guest.id, request: dndClear }));
      setDndClear(null);
      toast.success("Отметка «Не беспокоить» снята");
      try {
        await reload(false);
      } catch {
        toast.error("Не удалось обновить карточку. Обновите страницу");
      }
    } catch (e) {
      setDndError(e instanceof Error ? e.message : "Не удалось снять «Не беспокоить»");
    } finally {
      setDndBusy(false);
    }
  }

  // Объединение (только владелец, живой гость). Оставили эту карточку — перечитываем её;
  // оставили выбранную — переходим на неё: эта ушла в архив. Страница адрес сама не пишет,
  // переход — после того как действие закончилось (CLAUDE.md, «Запись адреса…»).
  async function merge(input: { keep: string; drop: string; request: string }) {
    try {
      await unwrap(mergeGuestsAction({ venue: venueId, ...input }));
    } catch (e) {
      // Ответ мог потеряться, а объединение — пройти: карточка и визиты перечитываются при
      // любой ошибке. Если эта карточка ушла в архив, на странице это будет видно сразу.
      void reload(false, true).catch(() => {});
      throw e;
    }
    forgetPrefetchedGuests();
    setMergeOpen(false);
    toast.success("Карточки объединены");
    if (input.keep !== guest.id) {
      router.push(`/crm/guests/${input.keep}`);
      return;
    }
    try {
      // Резервы второй карточки теперь у этой: визиты, сводка и предпочтения — заново.
      await reload(true, true);
    } catch {
      toast.error("Объединили, но не удалось обновить карточку. Обновите страницу");
    }
  }

  async function moreHistory() {
    const last = guest.history[guest.history.length - 1];
    if (!last) return;
    setLoadingMore(true);
    try {
      const next = await unwrap(loadGuestAction(venueId, guest.id, last.id));
      setHistoryMore(next.history.length > HISTORY_PAGE);
      setGuest((old) => ({ ...old, history: [...old.history, ...next.history.slice(0, HISTORY_PAGE)] }));
    } catch {
      toast.error("Не удалось загрузить историю");
    } finally {
      setLoadingMore(false);
    }
  }

  const pickPhoto = () => file.current?.click();
  const removePhoto = () => {
    setDraft((d) => ({ ...d, photoPath: null }));
    setPhotoUrl(null);
  };
  // Фото в шапке: наведение — крупное фото; нажатие (с правом менять гостя) — меню
  // «Заменить / Убрать». Без фото нажатие сразу открывает выбор файла.
  const avatarCircle = <GuestAvatar large guest={{ ...guest, photoUrl }} />;
  const zoomed = (trigger: ReactElement) =>
    photoUrl ? (
      <HoverCard openDelay={200} closeDelay={80}>
        <HoverCardTrigger asChild>{trigger}</HoverCardTrigger>
        <HoverCardContent side="bottom" align="start" collisionPadding={16} className="pointer-events-none w-80 max-w-[calc(100vw-32px)] p-2">
          {/* eslint-disable-next-line @next/next/no-img-element -- приватное фото через /api/media */}
          <img src={photoUrl} alt={`Фотография: ${guest.data.name ?? "гость"}`} className="max-h-[60dvh] w-full rounded-md object-contain" />
        </HoverCardContent>
      </HoverCard>
    ) : (
      trigger
    );
  const cameraBadge = (
    <span
      aria-hidden
      className="absolute -bottom-0.5 -right-0.5 flex size-6 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm transition-colors group-hover:text-foreground"
    >
      <Camera className="size-3.5" />
    </span>
  );
  const avatarButtonClass =
    "group relative shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";
  const headerAvatar = !canEdit ? (
    zoomed(<span className="block rounded-full">{avatarCircle}</span>)
  ) : photoUrl ? (
    <DropdownMenu>
      {zoomed(
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label="Фото гостя" disabled={uploading} className={avatarButtonClass}>
            {avatarCircle}
            {cameraBadge}
          </button>
        </DropdownMenuTrigger>,
      )}
      <DropdownMenuContent align="start">
        <DropdownMenuItem onSelect={pickPhoto}>
          <Upload />
          Заменить фото
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={removePhoto} className="text-destructive focus:text-destructive">
          <Trash2 />
          Убрать фото
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : (
    <button type="button" aria-label="Добавить фото" data-tip="Добавить фото" disabled={uploading} onClick={pickPhoto} className={avatarButtonClass}>
      {avatarCircle}
      {cameraBadge}
    </button>
  );

  const notesCount = guest.notes?.length ?? 0;

  /** Часть общей формы на вкладке. Черновик один на обе вкладки, полоса сохранения — одна. */
  const editForm = (sections: GuestFormSection[], onInvalid: (invalid: boolean) => void, suggestions?: GuestGameSuggestions) => (
    <form
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && !saving && !formInvalid && draft.name?.trim()) void save();
      }}
    >
      {/* Enter в поле сохраняет; видимая кнопка — в полосе. */}
      <button type="submit" tabIndex={-1} aria-hidden className="sr-only" />
      <fieldset disabled={saving} className="flex flex-col gap-5">
        {restoredBanner && (
          <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[13px]">
            {RESTORED_TEXT}
          </p>
        )}
        <GuestForm
          key={formKey}
          draft={draft}
          setDraft={setDraft}
          isNew={false}
          canBenefits={guest.canBenefits === true}
          layout="page"
          sections={sections}
          onInvalidChange={onInvalid}
          gameSuggestions={suggestions}
        />
      </fieldset>
    </form>
  );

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
            portrait={portraitError ? null : portrait}
            onOpenVisits={() => setTab("visits")}
            onOpenHistory={() => setTab("history")}
          />
        }
      >
        <ProfileHeader
          name={draft.name?.trim() || guest.data.name || "Гость"}
          wrapName
          avatar={headerAvatar}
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
          {status && (
            <span className="inline-flex items-center gap-1.5">
              <GuestStatusBadge status={status} />
              <GuestStatusHelp status={status} rules={portrait?.metrics?.rules ?? null} />
              {statusSince && <span className="text-sm tabular-nums text-muted-foreground">{statusSince}</span>}
            </span>
          )}
          {guest.archived && <StatusBadge>В архиве</StatusBadge>}
          {guest.data.regular && (
            <StatusBadge tone="accent" icon={<Gem />}>
              Постоянный
            </StatusBadge>
          )}
          {/* Бейдж — по живому снимку бота (профиль), а не по источнику: удалённый ботом
              гость остаётся источником карточки, но «В боте» уже не он. */}
          {guest.canDetails && bot && (
            <StatusBadge tone="info" icon={<Send />} tip="Гость зарегистрирован в Telegram-боте: его вкусы и миксы — во вкладке «Предпочтения»">
              В боте
            </StatusBadge>
          )}
          {guest.canDetails && guest.data.faceId && (
            <StatusBadge tone="success" icon={<ScanFace />}>
              Face ID
            </StatusBadge>
          )}
          {birthday && !guest.archived && <StatusBadge tone="warning">{birthday}</StatusBadge>}
          {guest.canDetails && guest.dnd === true && (
            <span className="inline-flex items-center gap-1">
              <StatusBadge icon={<BellOff />} tip="С гостем не связываемся: во вкладках статусов он внизу">
                Не беспокоить
              </StatusBadge>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-[13px] text-muted-foreground hover:text-foreground"
                onClick={() => {
                  setDndError(null);
                  setDndClear(randomUuid());
                }}
              >
                Снять
              </Button>
            </span>
          )}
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
            <TabsTrigger value="main">Основное</TabsTrigger>
            <TabsTrigger value="about">О госте</TabsTrigger>
            <TabsTrigger value="preferences">Предпочтения</TabsTrigger>
            <TabsTrigger value="visits">Визиты</TabsTrigger>
            <TabsTrigger value="history">История</TabsTrigger>
            {guest.canManage && <TabsTrigger value="danger">Опасная зона</TabsTrigger>}
          </ProfileTabsList>

          {/* «Основное» и «О госте» смонтированы всегда: у формы свои строки
              (недописанный телефон), правка не теряется при переходе по вкладкам. */}
          <TabsContent value="main" forceMount className="flex flex-col gap-5 data-[state=inactive]:hidden">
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
            {canEdit ? (
              editForm(MAIN_SECTIONS, setFormInvalid)
            ) : (
              <section className="rounded-[14px] border bg-card p-5 sm:p-6">
                {guest.archived && (
                  <p className="mb-4 flex items-center gap-2 text-[13px] text-muted-foreground">
                    <Lock className="size-3.5" aria-hidden />
                    Гость в архиве. Чтобы менять карточку, восстановите его во вкладке «Опасная зона»
                  </p>
                )}
                <GuestDetails
                  detail={{ ...guest, canManage: false, notes: [], friends: [], canNote: false, lastVisit: null, usualTime: null }}
                  onAddNote={addNote}
                  onDeleteNote={(n) => deleteNote(n.id)}
                  onAddFriend={(f) => friend("add", f.id)}
                  onRemoveFriend={(f) => friend("remove", f.id)}
                  findGuests={findGuests}
                />
              </section>
            )}
          </TabsContent>

          <TabsContent value="about" forceMount className="flex flex-col gap-5 data-[state=inactive]:hidden">
            {!guest.canDetails ? (
              <EmptyState
                icon={Lock}
                title="Сведения скрыты"
                description="Анкета, знакомые и заметки гостя видны с правом просмотра подробностей гостей"
              />
            ) : (
              <>
                {/* Без права менять гостя анкета видна во «Основном», в сведениях блоками. */}
                {canEdit && editForm(ABOUT_SECTIONS, noop)}
                <ProfileSection
                  title="Знакомые"
                  description="Кого из гостей можно подсадить друг к другу при полной посадке"
                >
                  <GuestFriendsEditor
                    guestId={guest.id}
                    friends={guest.friends ?? []}
                    canManage={guest.canManage && !guest.archived}
                    onAdd={(f) => friend("add", f.id)}
                    onRemove={(f) => friend("remove", f.id)}
                    find={findGuests}
                  />
                </ProfileSection>
                <ProfileSection
                  title="Заметки сотрудников"
                  description="Что команде стоит знать о госте. Заметки о визитах добавляются и из «Резервов»"
                >
                  <div className="flex flex-col gap-4">
                    {guest.canNote && !guest.archived && <GuestNoteComposer onSubmit={addNote} />}
                    <GuestNotesFeed
                      notes={guest.notes ?? []}
                      onDelete={(n) => deleteNote(n.id)}
                      empty={notesCount === 0 ? "Заметок пока нет" : undefined}
                    />
                  </div>
                </ProfileSection>
              </>
            )}
          </TabsContent>

          <TabsContent value="preferences">
            <GuestPreferencesTab
              canDetails={guest.canDetails}
              notionPrefs={guest.notionPrefs}
              visits={visitsError ? null : visits}
              summary={summary}
              portrait={portrait}
              portraitError={portraitError}
              bot={bot}
              botError={botError}
              visits12m={guest.visits12m ?? null}
              gamesForm={canEditGames ? editForm(GAMES_SECTIONS, noop, gameSuggestions) : null}
              boardGames={guest.data.boardGames}
              consoleGames={guest.data.consoleGames}
              onRemoveNotion={canEdit ? removeNotion : undefined}
            />
          </TabsContent>

          <TabsContent value="visits">
            <GuestVisitsTab
              data={visits}
              error={visitsError}
              activeVenueId={venueId}
              bookHref={bookHref}
              multiVenue={summary?.multiVenue ?? false}
              portrait={portraitError ? null : portrait}
              canDetails={guest.canDetails}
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
                  description="Гость пропадёт из списка и поиска. Визиты, заметки и история сохранятся, вернуть можно в любой момент"
                  actionLabel="В архив"
                  disabled={dirty}
                  onAction={() => setConfirm("archive")}
                />
              )}
              {guest.canMerge && !guest.archived && (
                <ProfileDangerAction
                  icon={Combine}
                  title="Объединить с другим гостем"
                  description="Для двух карточек одного человека: визиты, заметки, знакомые и карта Quick Resto перейдут к оставленной, вторая уйдёт в архив. Отменить нельзя"
                  actionLabel="Объединить"
                  disabled={dirty}
                  onAction={() => setMergeOpen(true)}
                />
              )}
              {dirty && !guest.archived && (
                <p className="px-1 text-[13px] text-muted-foreground">Сначала сохраните или отмените изменения</p>
              )}
            </TabsContent>
          )}
        </Tabs>
        {bar}
      </ProfilePageFrame>

      {guest.canMerge && !guest.archived && (
        <GuestMergeDialog
          open={mergeOpen}
          onOpenChange={setMergeOpen}
          guest={{
            id: guest.id,
            name: guest.data.name?.trim() || "без имени",
            hint: guest.canDetails
              ? (splitContacts(guest.data.contacts).phones.map(formatPhoneDisplay)[0] ?? guest.data.groupTitle ?? null)
              : (guest.data.groupTitle ?? null),
            photoUrl: guest.photoUrl ?? null,
          }}
          find={findGuests}
          onMerge={merge}
        />
      )}

      <ConfirmDialog
        open={!!dndClear}
        onOpenChange={(o) => {
          if (!o && !dndBusy) {
            setDndClear(null);
            setDndError(null);
          }
        }}
        title="Снять «Не беспокоить»?"
        description="Гость встанет на своё место во вкладке статуса, с ним можно будет отмечать контакты"
        confirmLabel="Снять отметку"
        pendingLabel="Сохраняем…"
        icon={BellRing}
        busy={dndBusy}
        error={dndError}
        onConfirm={() => void clearDnd()}
      />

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
            ? "Визиты, заметки и история сохранятся. Вернуть гостя можно во вкладке «Опасная зона»"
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
