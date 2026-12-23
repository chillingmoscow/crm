"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { addDays } from "date-fns";
import { ArrowRight } from "lucide-react";
import { toast } from "sonner";

import { useConfirm } from "@/components/shared/confirm-dialog";
import { useDiscardGuard } from "@/components/shared/discard-changes-dialog";
import { Button } from "@/components/ui/button";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { DatePicker } from "@/components/ui/date-picker";
import { Field, RequiredMark } from "@/components/ui/field";
import { OptionSelect } from "@/components/ui/option-select";
import { Textarea } from "@/components/ui/textarea";
import { TimePicker } from "@/components/ui/time-picker";
import { unwrapAction } from "@/lib/actions/result";
import { deploySafe, keepDraft, readKeptDraft, useDeployDraft, useRestoredDraft } from "@/lib/deploy/client";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import { randomUuid } from "@/lib/hall/uuid";
import { runWithConcurrency } from "@/lib/run-with-concurrency";
import {
  activeTemplate,
  actWhen,
  addProduct,
  commentRequired,
  cookingLineIssue,
  cookingPreviewRequest,
  currentCookingPreview,
  emptyForm,
  formHasInput,
  isActKind,
  lineQuantity,
  MAX_BACKDATE_DAYS,
  MAX_COMMENT,
  maxLines,
  photoRequired,
  PREVIEW_TIMEOUT_MS,
  PREVIEW_TIMEOUT_TEXT,
  PREVIEW_UNAVAILABLE_TEXT,
  quantityText,
  readFormDraft,
  setupBlocker,
  submitBlocker,
  toSaveLines,
  type ActForm,
  type ActFormLine,
  type ActFormProduct,
  type ActFormSetup,
  type ActWhen,
  whenIssue,
  type ActKind,
  type CookingLineIssue,
  type CookingPreviewState,
} from "@/lib/stock/acts/form";
import type { StockActCard } from "@/lib/stock/acts/card";
import { formatSmall, processingResults } from "@/lib/stock/acts/processing";
import {
  loadActFormOptions,
  loadProcessingProducts,
  postStockActAction as postStockActActionRaw,
  previewCooking,
  saveStockAct as saveStockActRaw,
  uploadStockActPhoto as uploadStockActPhotoRaw,
  type ProcessingProducts,
} from "@/app/(dashboard)/documents/writeoffs/acts-actions";
import { ActLineEditor } from "./act-line-editor";
import { ActPhotos } from "./act-photos";
import { toastPosted } from "./posted-toast";
import { PhotoViewer, type ViewedPhoto } from "./product-photo";
import { ProductPicker } from "./product-picker";
import { compressActPhoto } from "./compress-photo";

// Пишущие действия — через `deploySafe`: «старая страница» перезагружает экран, форма
// возвращается из черновика с тем же ключом запроса (повтор не создаст второй акт).
const saveStockAct = deploySafe(saveStockActRaw);
const uploadStockActPhoto = deploySafe(uploadStockActPhotoRaw);
const postStockAct = deploySafe(postStockActActionRaw);
/** Ответ не дошёл: провёлся акт или нет, покажет список. */
const postFailed = () => ({ ok: false as const, error: "Нет ответа от сервера" });

/** Черновик открытой формы на время выкатки (`useDeployDraft`); у каждого вида свой. */
const DEPLOY_FORM: Record<ActKind, string> = {
  writeoff: "stock.act",
  cooking: "stock.act.cooking",
  processing: "stock.act.processing",
};
/** Ввод новой формы, который переживает закрытие окна (не правка своего акта). */
const KEPT_FORM: Record<ActKind, string> = {
  writeoff: "stock.act.kept",
  cooking: "stock.act.cooking.kept",
  processing: "stock.act.processing.kept",
};
/** Подписи формы каждого вида. */
const TEXT: Record<ActKind, { create: string; edit: string; lines: string; search: string; settings: string }> = {
  writeoff: {
    create: "Новое списание",
    edit: "Изменение списания",
    lines: "Что списываем",
    search: "Найти позицию",
    settings: "причины списания",
  },
  cooking: {
    create: "Новое приготовление",
    edit: "Изменение приготовления",
    lines: "Что приготовили",
    search: "Найти полуфабрикат или блюдо",
    settings: "настройки приготовления",
  },
  processing: {
    create: "Новая переработка",
    edit: "Изменение переработки",
    lines: "Что перекладываем",
    search: "Найти позицию",
    settings: "шаблоны переработки",
  },
};
/** Состав приготовления считается после паузы в вводе позиции или количества. */
const PREVIEW_DELAY_MS = 600;

/** Черновик этого вида; черновик другого вида форме не подходит. */
function draftOf(value: unknown, kind: ActKind): ActForm | null {
  const draft = readFormDraft(value);
  return draft?.kind === kind ? draft : null;
}

export type StockActSaved = { id: string; revision: number; status: string; repeated: boolean };

function formFromCard(card: StockActCard): ActForm {
  const kind: ActKind = isActKind(card.kind) ? card.kind : "writeoff";
  return {
    requestKey: randomUuid(),
    kind,
    actId: card.id,
    revision: card.revision,
    comment: card.comment ?? "",
    reasonExternalId: card.reasonExternalId,
    templateId: card.processing?.templateId ?? null,
    photos: card.photos,
    when: null,
    occurredAt: card.occurredAt,
    fromPhone: card.fromPhone,
    lines: card.lines.map((l) => ({
      key: l.id,
      product: {
        id: l.productId,
        name: l.name,
        kind: l.productKind,
        unitName: l.unitName,
        groupName: null,
        photoUrl: l.catalogPhotoUrl,
        photoFullUrl: l.catalogPhotoFullUrl,
      },
      quantity: quantityText(l.quantity, kind, l.unitName),
    })),
  };
}

const editable = (f: ActForm | null) => f && [f.lines, f.reasonExternalId, f.templateId, f.when, f.photos, f.comment];
const sameForm = (a: ActForm | null, b: ActForm | null) => JSON.stringify(editable(a)) === JSON.stringify(editable(b));

/**
 * Форма акта одного вида (`kind`): списания, приготовления или переработки. Это разные документы, у каждого
 * свой раздел, поэтому переключателя вида нет. Окно на весь экран телефона, боковая панель на
 * компьютере.
 * `openNew` — новый акт (введённое переживает закрытие окна, обновление приложения и
 * сбой сети), `openEdit` — правка своего непроведённого акта. После сохранения —
 * `onSaved`, где экран перечитывает «Мои акты» серверным действием.
 */
export function useStockActSheet({
  venueId,
  kind,
  initialSetup,
  onSaved,
}: {
  venueId: string;
  kind: ActKind;
  /** Причины и склад, уже загруженные страницей; иначе загрузятся при первом открытии. */
  initialSetup?: ActFormSetup;
  onSaved?: (saved: StockActSaved) => Promise<unknown> | void;
}): { openNew: () => void; openEdit: (card: StockActCard) => void; sheet: ReactNode } {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<ActForm | null>(null);
  /** Правка: форма на момент открытия — чтобы спросить «Не сохранять изменения?». */
  const [base, setBase] = useState<ActForm | null>(null);
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const [restoredNote, setRestoredNote] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Идёт «Сохранить и провести» — крутится её кнопка. */
  const [posting, setPosting] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(0);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [viewer, setViewer] = useState<ViewedPhoto | null>(null);
  /** Строка, которую только что добавили: в ней сразу вводят количество. */
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [reasons, setReasons] = useState<
    { kind: "ready"; setup: ActFormSetup } | { kind: "loading" } | { kind: "error"; message: string } | { kind: "idle" }
  >(initialSetup ? { kind: "ready", setup: initialSetup } : { kind: "idle" });
  const { confirm, dialog: confirmDialog } = useConfirm();
  const editing = !!form?.actId;
  const dirtyEdit = editing && !sameForm(form, base);
  const { guard, dialog: discardDialog } = useDiscardGuard(dirtyEdit);

  // Пока окно открыто — черновик на случай выкатки; ввод нового акта — ещё и после закрытия.
  useDeployDraft(DEPLOY_FORM[kind], open && !!form, form);
  useEffect(() => {
    if (form && !form.actId) keepDraft(KEPT_FORM[kind], formHasInput(form) ? form : null);
  }, [form, kind]);

  const loadReasons = useCallback(() => {
    setReasons({ kind: "loading" });
    loadActFormOptions(venueId, kind)
      .then(unwrapAction)
      .then((r) => setReasons({ kind: "ready", setup: r }))
      .catch((e: unknown) =>
        setReasons({ kind: "error", message: e instanceof Error ? e.message : "Не удалось загрузить причины списания" }),
      );
  }, [venueId, kind]);
  useEffect(() => {
    if (open && reasons.kind === "idle") loadReasons();
  }, [open, reasons.kind, loadReasons]);

  // Шаблоны переработки могли поменять, пока страница открыта (экран станции — весь день):
  // перечитываем при каждом открытии формы. Не вышло — работаем с теми, что есть.
  useEffect(() => {
    if (!open || kind !== "processing") return;
    let active = true;
    loadActFormOptions(venueId, kind)
      .then((r) => active && r.ok && setReasons({ kind: "ready", setup: r.data }))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, kind, venueId]);

  // Переработка: позиции шаблона с остатком склада — сразу все, поиск по ним на устройстве.
  // Читаются при каждом открытии формы: остаток мог измениться.
  const template =
    form && reasons.kind === "ready" ? activeTemplate(form, reasons.setup.templates) : null;
  const templateId = open ? (template?.id ?? null) : null;
  const [catalog, setCatalog] = useState<
    ({ kind: "ready"; templateId: string } & ProcessingProducts) | { kind: "loading" } | { kind: "error"; message: string }
  >({ kind: "loading" });
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  useEffect(() => {
    if (!templateId) return;
    let active = true;
    setCatalog((c) => (c.kind === "ready" && c.templateId === templateId ? c : { kind: "loading" }));
    loadProcessingProducts(venueId, templateId)
      .then(unwrapAction)
      .then((r) => active && setCatalog({ kind: "ready", templateId, ...r }))
      .catch(
        (e: unknown) =>
          active && setCatalog({ kind: "error", message: e instanceof Error ? e.message : "Не удалось загрузить позиции" }),
      );
    return () => {
      active = false;
    };
  }, [venueId, templateId, catalogAttempt]);
  const stockById = useMemo(
    () => new Map(catalog.kind === "ready" ? catalog.products.map((p) => [p.id, p.stock]) : []),
    [catalog],
  );

  // Состав приготовления: через паузу после последней правки позиции или количества.
  // Ответ идёт по порядку отправленных строк и раскладывается по их ключам. Отказ действия
  // (ввод, права) — `refused`: текст виден, отправить нельзя; сбой сети или Quick Resto и
  // ответ дольше `PREVIEW_TIMEOUT_MS` — `unavailable`: отправить можно. Открытие формы и
  // «Пересчитать» сбрасывают посчитанное (`setPreview(null)`) — состав считается заново:
  // техкарту могли поправить, пока форма была закрыта.
  const [preview, setPreview] = useState<CookingPreviewState | null>(null);
  const request = form?.kind === "cooking" ? cookingPreviewRequest(form) : null;
  const previewSig = open && request ? request.sig : "";
  const doneSig = preview?.sig ?? null;
  const requestRef = useRef(request);
  useEffect(() => {
    requestRef.current = request;
  });
  useEffect(() => {
    if (!previewSig || doneSig === previewSig) return;
    let settled = false;
    let timeout: number | undefined;
    const finish = (next: CookingPreviewState) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      if (requestRef.current?.sig === next.sig) setPreview(next);
    };
    const timer = window.setTimeout(() => {
      const sent = requestRef.current;
      if (!sent || sent.sig !== previewSig) return;
      const unavailable = (reason: string, issues?: Array<CookingLineIssue | null>): CookingPreviewState => ({
        kind: "unavailable",
        sig: sent.sig,
        reason,
        issues: Object.fromEntries(
          sent.keys.flatMap((key, i) => (issues?.[i] ? [[key, issues[i]] as const] : [])),
        ),
      });
      timeout = window.setTimeout(() => finish(unavailable(PREVIEW_TIMEOUT_TEXT)), PREVIEW_TIMEOUT_MS);
      previewCooking(venueId, sent.lines).then(
        (result) => {
          if (!result.ok) return finish({ kind: "refused", sig: sent.sig, reason: result.error });
          const r = result.data;
          finish(
            r.kind === "ready"
              ? {
                  kind: "ready",
                  sig: sent.sig,
                  lines: Object.fromEntries(
                    sent.keys.map((key, i) => [
                      key,
                      { issue: r.lines[i]?.issue ?? null, components: r.lines[i]?.components ?? [] },
                    ]),
                  ),
                }
              : unavailable(r.reason, r.issues),
          );
        },
        () => finish(unavailable(PREVIEW_UNAVAILABLE_TEXT)),
      );
    }, PREVIEW_DELAY_MS);
    return () => {
      settled = true;
      window.clearTimeout(timer);
      window.clearTimeout(timeout);
    };
  }, [previewSig, doneSig, venueId]);
  const recompute = useCallback(() => setPreview(null), []);

  // Окно было открыто, когда приложение обновилось: открываем снова с введённым и тем же
  // ключом запроса.
  const [restored, dropRestored] = useRestoredDraft<unknown>(DEPLOY_FORM[kind]);
  useEffect(() => {
    if (!restored) return;
    dropRestored();
    const draft = draftOf(restored, kind);
    if (!draft) return;
    setForm(draft);
    setBase(draft.actId ? draft : null);
    setPreview(null);
    setOpenedAt(new Date().toISOString());
    setRestoredNote(true);
    setError(null);
    setOpen(true);
  }, [restored, dropRestored, kind]);

  const reset = () => {
    setError(null);
    setRestoredNote(false);
    setPhotoError(null);
    setFreshKey(null);
    setPreview(null);
    setOpenedAt(new Date().toISOString());
  };

  const openNew = useCallback(() => {
    if (busyRef.current) return;
    reset();
    setBase(null);
    setForm((current) => {
      if (current && !current.actId) return current;
      return draftOf(readKeptDraft(KEPT_FORM[kind]), kind) ?? emptyForm(randomUuid(), kind);
    });
    setOpen(true);
  }, [kind]);

  const openEdit = useCallback((card: StockActCard) => {
    if (busyRef.current) return;
    reset();
    const next = formFromCard(card);
    setForm(next);
    setBase(next);
    setOpenedAt(card.occurredAt);
    setOpen(true);
  }, []);

  const close = () => {
    if (busyRef.current) return;
    guard(() => {
      setOpen(false);
      setRestoredNote(false);
      // Новый акт остаётся в форме (и в черновике): открыли снова — всё на месте.
      // Правка своего акта при закрытии сбрасывается.
      setForm((current) => (current?.actId ? null : current));
    });
  };

  const setWhen = (change: Partial<ActWhen>) =>
    setForm((f) => (f && shownWhen ? { ...f, when: { ...shownWhen, ...f.when, ...change } } : f));
  const pickProduct = (product: ActFormProduct) => {
    const key = randomUuid();
    setFreshKey(key);
    setForm((f) => (f ? addProduct(f, product, key) : f));
  };
  const updateLine = (key: string, next: ActFormLine) =>
    setForm((f) => (f ? { ...f, lines: f.lines.map((l) => (l.key === key ? next : l)) } : f));

  async function addPhotos(files: File[]) {
    if (!form) return;
    // Форму могли очистить или открыть другую, пока фото грузилось: чужим оно не станет.
    const { requestKey } = form;
    setPhotoError(null);
    setUploading((n) => n + files.length);
    // Пачкой по три: по одному — долго, все сразу — тяжело для телефона.
    await runWithConcurrency(files, 3, async (file) => {
      try {
        const data = new FormData();
        data.append("file", await compressActPhoto(file));
        const photo = unwrapAction(await uploadStockActPhoto(data));
        setForm((f) =>
          f?.requestKey === requestKey ? { ...f, photos: [...f.photos, { fileId: photo.fileId, url: photo.url }] } : f,
        );
      } catch (e) {
        setPhotoError(e instanceof Error ? e.message : "Не удалось загрузить фотографию");
      } finally {
        setUploading((n) => Math.max(0, n - 1));
      }
    });
  }

  const cooking = kind === "cooking";
  const processing = kind === "processing";
  const text = TEXT[kind];
  const results =
    form && template
      ? processingResults(
          template,
          form.lines.flatMap((l) => {
            const quantity = lineQuantity(kind, l);
            return l.product && quantity !== null ? [{ name: l.product.name, quantity, unitName: l.product.unitName }] : [];
          }),
        )
      : [];
  const reasonList = reasons.kind === "ready" ? reasons.setup.reasons : [];
  // Вид не настроен (нет склада, у списания — ещё и причин): позиции не показываем вовсе —
  // заполненное всё равно не сохранится.
  const notConfigured = reasons.kind === "ready" ? setupBlocker(reasons.setup, kind) : null;
  const shownPreview = form && cooking ? currentCookingPreview(form, preview) : null;
  const blocker = !form
    ? null
    : notConfigured
      ? notConfigured
      : uploading > 0
        ? "Дождитесь загрузки фото"
        : reasons.kind !== "ready"
          ? `${reasons.kind === "error" ? "Не загрузились" : "Загружаем"} ${text.settings}`
          : (whenIssue(form.when, reasons.setup.timezone, Date.now()) ?? submitBlocker(form, reasons.setup, preview));
  // Состав не загрузился: отправить можно, Quick Resto посчитает его сам.
  const previewNote =
    shownPreview?.kind === "unavailable" && !blocker && !notConfigured ? PREVIEW_UNAVAILABLE_TEXT : null;
  // «Пересчитать» у подписи под кнопкой — когда она про состав целиком (не загрузился, отклонён).
  const previewRetry =
    !error &&
    !busy &&
    (previewNote !== null || (shownPreview?.kind === "refused" && blocker === shownPreview.reason)) ? (
      <button type="button" className="text-[13px] text-brand hover:underline" onClick={recompute}>
        Пересчитать
      </button>
    ) : null;

  /**
   * Сохранить; `andPost` — ещё и провести (у того, кто проводит акты). Акт уже сохранён, если
   * провести не вышло: форма закрывается, а он ждёт проведения в списке. Плательщик — сам, по
   * причине; другого выбирают в карточке.
   */
  async function submit(andPost = false) {
    if (!form || busyRef.current || blocker) return;
    busyRef.current = true;
    setBusy(true);
    setPosting(andPost);
    setError(null);
    try {
      const saved = unwrapAction(
        await saveStockAct({
          venueId,
          actId: form.actId ?? undefined,
          revision: form.revision ?? undefined,
          requestKey: form.requestKey,
          kind: form.kind,
          comment: form.comment.trim() || null,
          reasonExternalId: form.reasonExternalId,
          templateId: template?.id ?? null,
          photoFileIds: form.photos.map((p) => p.fileId),
          when: form.when,
          lines: toSaveLines(form),
        }),
      );
      if (!form.actId) keepDraft(KEPT_FORM[kind], null);
      // Не дошёл до Quick Resto — проводить нечего, об этом скажет обычное сообщение.
      const posted =
        andPost && saved.status === "pending" ? await postStockAct(saved.id, saved.revision, null).catch(postFailed) : null;
      setOpen(false);
      setForm(null);
      setBase(null);
      setRestoredNote(false);
      if (posted?.ok) toastPosted(posted.data, new Map(form.lines.map((l) => [l.product?.name ?? "", l.product?.unitName ?? null])));
      else if (processing)
        toast.success(saved.repeated ? "Этот акт уже был отправлен" : "Акт сохранён, проводим его в Quick Resto", {
          description: "Можно закрыть страницу: статус в списке обновится сам",
        });
      else if (posted) toast.error("Акт сохранён, но не проведён", { description: `${posted.error}. Откройте акт в списке и проведите ещё раз` });
      else if (saved.status === "pending" || saved.status === "posting" || saved.status === "posted")
        toast.success(
          saved.repeated
            ? "Этот акт уже был отправлен"
            : form.actId
              ? "Акт сохранён"
              : form.kind === "cooking"
                ? "Готово, приготовление ждёт проведения"
                : "Готово, акт ждёт проведения",
        );
      else
        toast.warning("Акт сохранён, но не отправлен в Quick Resto", {
          description: andPost
            ? "Отправим ещё раз автоматически. Провести можно будет после отправки"
            : "Отправим ещё раз автоматически. Можно не оформлять заново",
        });
      await onSaved?.(saved);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось сохранить акт");
    } finally {
      busyRef.current = false;
      setBusy(false);
      setPosting(false);
    }
  }

  async function clearForm() {
    if (!form || form.actId) return;
    if (
      !(await confirm({
        title: "Очистить форму?",
        description: processing ? "Позиции и комментарий уберутся из формы" : "Позиции, фото и комментарий уберутся из формы",
        confirmLabel: "Очистить форму",
        tone: "destructive",
      }))
    )
      return;
    reset();
    setForm(emptyForm(randomUuid(), form.kind));
  }

  const shownLines = form?.lines ?? [];
  const reasonsLoading = reasons.kind === "loading" || reasons.kind === "idle";
  const canAddLine = shownLines.length < maxLines(kind);
  const setup = reasons.kind === "ready" ? reasons.setup : null;
  // Не выбирали — показываем «сейчас», а у правки — дату акта.
  const shownWhen =
    form?.when ?? (setup ? actWhen(form?.occurredAt ?? openedAt ?? new Date(), setup.timezone) : null);
  const now = new Date();
  const mustComment = !!form && !!setup && commentRequired(form, setup);

  const sheet = (
    <>
      <EditDrawer
        open={open && !!form}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title={editing ? text.edit : text.create}
        footer={
          <div className="flex w-full flex-col gap-3">
            {error ? (
              <p role="alert" className="text-xs text-destructive">{error}</p>
            ) : blocker && !notConfigured ? (
              <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                <span>{blocker}</span>
                {previewRetry}
              </p>
            ) : previewNote ? (
              <p role="status" className="flex flex-wrap items-center gap-x-2 text-xs text-amber-700 dark:text-amber-400">
                <span>{previewNote}</span>
                {previewRetry}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              {!editing && !notConfigured && form && formHasInput(form) && (
                <Button
                  type="button"
                  variant="ghost"
                  className="mr-auto text-muted-foreground"
                  disabled={busy}
                  onClick={() => void clearForm()}
                >
                  Очистить
                </Button>
              )}
              {setup?.canPost && !processing && !notConfigured ? (
                // Кто проводит, тому акт ждать некого. Закрыть форму — крестиком: трём кнопкам
                // на телефоне тесно.
                <>
                  <Button
                    type="button"
                    variant="outline"
                    status={busy && !posting ? "pending" : "idle"}
                    disabled={busy || !!blocker}
                    onClick={() => void submit()}
                  >
                    Сохранить
                  </Button>
                  <Button
                    type="button"
                    className="min-w-32"
                    status={busy && posting ? "pending" : "idle"}
                    disabled={busy || !!blocker}
                    aria-label="Сохранить и провести"
                    onClick={() => void submit(true)}
                  >
                    <span className="sm:hidden">Провести</span>
                    <span className="hidden sm:inline">Сохранить и провести</span>
                  </Button>
                </>
              ) : (
                <>
                  <Button type="button" variant="outline" disabled={busy} onClick={close}>
                    {editing ? "Отмена" : "Закрыть"}
                  </Button>
                  <Button
                    type="button"
                    className="min-w-32"
                    status={busy ? "pending" : "idle"}
                    disabled={busy || !!blocker}
                    onClick={() => void submit()}
                  >
                    {!editing ? "Отправить" : processing ? "Сохранить и провести" : "Сохранить"}
                  </Button>
                </>
              )}
            </div>
          </div>
        }
      >
        {form && (
          <>
            {restoredNote && !error && (
              <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
                {RESTORED_TEXT}
              </p>
            )}
            {notConfigured && (
              <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
                {notConfigured}
              </p>
            )}
            {reasons.kind === "error" && (
              <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
                <p>{reasons.message}</p>
                <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={loadReasons}>
                  Повторить
                </Button>
              </div>
            )}
            {!notConfigured && (
              <>
                <div className="grid grid-cols-[minmax(0,1fr)_7.5rem] gap-3">
                  <Field label="Дата">
                    {(control) => (
                      <DatePicker
                        {...control}
                        value={shownWhen?.date ?? ""}
                        clearable={false}
                        disabled={busy || !shownWhen}
                        fromDate={addDays(now, -MAX_BACKDATE_DAYS)}
                        toDate={now}
                        startYear={now.getFullYear() - 1}
                        endYear={now.getFullYear()}
                        onChange={(date) => date && setWhen({ date })}
                      />
                    )}
                  </Field>
                  <Field label="Время">
                    {(control) => (
                      <TimePicker
                        {...control}
                        value={shownWhen?.time ?? ""}
                        clearable={false}
                        disabled={busy || !shownWhen}
                        onChange={(time) => time && setWhen({ time })}
                      />
                    )}
                  </Field>
                </div>
                {processing && setup && (setup.templates.length > 1 || !template) && (
                  <Field label="Шаблон" required>
                    {(control) => (
                      <OptionSelect
                        {...control}
                        value={template?.id ?? ""}
                        placeholder="Выберите шаблон"
                        onValueChange={(v) => setForm((f) => (f ? { ...f, templateId: v } : f))}
                        disabled={busy}
                        options={setup.templates.map((t) => ({ value: t.id, label: t.name }))}
                      />
                    )}
                  </Field>
                )}
                {template && (
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                    <span className="break-words">{template.fromTitle}</span>
                    <ArrowRight className="size-4 shrink-0 text-muted-foreground" role="img" aria-label="на склад" />
                    <span className="break-words">{template.toTitle}</span>
                  </p>
                )}
                {kind === "writeoff" && (
                  <Field label="Причина" required>
                    {(control) => (
                      <OptionSelect
                        {...control}
                        value={form.reasonExternalId === null ? "" : String(form.reasonExternalId)}
                        onValueChange={(v) =>
                          setForm((f) => (f ? { ...f, reasonExternalId: v ? Number(v) : null } : f))
                        }
                        placeholder={reasonsLoading ? "Загружаем причины…" : "Выберите причину"}
                        disabled={busy || reasonsLoading || reasonList.length === 0}
                        options={reasonList.map((r) => ({ value: String(r.externalId), label: r.title }))}
                      />
                    )}
                  </Field>
                )}
                <div role="group" aria-label="Позиции" className="space-y-2">
                  <p className="text-sm font-medium leading-none">
                    {text.lines}
                    <RequiredMark />
                  </p>
                  {shownLines.length > 0 && (
                    <ul className="divide-y divide-border" aria-label="Позиции акта">
                      {shownLines.map((line) => (
                        <ActLineEditor
                          key={line.key}
                          kind={kind}
                          line={line}
                          composition={
                            cooking
                              ? shownPreview?.kind === "ready"
                                ? (shownPreview.lines[line.key] ?? null)
                                : shownPreview && cookingLineIssue(shownPreview, line.key)
                                  ? { issue: cookingLineIssue(shownPreview, line.key), components: [] }
                                  : request?.keys.includes(line.key) && !shownPreview
                                    ? "pending"
                                    : null
                              : null
                          }
                          stock={line.product ? (stockById.get(line.product.id) ?? null) : null}
                          onRecompute={recompute}
                          disabled={busy}
                          focusQuantity={line.key === freshKey}
                          onChange={(next) => updateLine(line.key, next)}
                          onRemove={() =>
                            setForm((f) => (f ? { ...f, lines: f.lines.filter((l) => l.key !== line.key) } : f))
                          }
                          onOpenPhoto={setViewer}
                        />
                      ))}
                    </ul>
                  )}
                  {canAddLine && (!processing || template) && (
                    <ProductPicker
                      venueId={venueId}
                      mode={kind}
                      catalog={
                        processing
                          ? {
                              state: catalog.kind === "error" ? catalog.message : catalog.kind,
                              products: catalog.kind === "ready" ? catalog.products : [],
                              taken: shownLines.flatMap((l) => (l.product ? [l.product.id] : [])),
                              onRetry: () => setCatalogAttempt((n) => n + 1),
                            }
                          : undefined
                      }
                      placeholder={shownLines.length > 0 ? "Добавить ещё позицию" : text.search}
                      disabled={busy}
                      onPick={pickProduct}
                      onOpenPhoto={setViewer}
                    />
                  )}
                  {processing && catalog.kind === "ready" && catalog.stockError && (
                    <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                      <span>Остаток не загрузился: {catalog.stockError}</span>
                      <button
                        type="button"
                        className="text-[13px] text-brand hover:underline"
                        onClick={() => setCatalogAttempt((n) => n + 1)}
                      >
                        Повторить
                      </button>
                    </p>
                  )}
                </div>
                {template && results.length > 0 && (
                  <div className="space-y-2 rounded-lg border p-3">
                    <p className="text-[13px] text-muted-foreground">Появится на складе «{template.toTitle}»:</p>
                    <ul className="space-y-1.5" aria-live="polite">
                      {results.map((r) => (
                        <li key={r.category} className="flex min-w-0 items-start justify-between gap-3 text-sm">
                          <span className="min-w-0 break-words">{r.name}</span>
                          <span className="shrink-0 font-medium tabular-nums">{formatSmall(r.quantity, r.unitName)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {!processing && (
                  <ActPhotos
                    photos={form.photos}
                    uploading={uploading}
                    required={!!setup && photoRequired(form, setup)}
                    error={photoError}
                    disabled={busy}
                    onAdd={(files) => void addPhotos(files)}
                    onRemove={(fileId) =>
                      setForm((f) => (f ? { ...f, photos: f.photos.filter((p) => p.fileId !== fileId) } : f))
                    }
                    onOpen={setViewer}
                  />
                )}
                <Field label="Комментарий" required={mustComment}>
                  {(control) => (
                    <Textarea
                      {...control}
                      rows={3}
                      maxLength={MAX_COMMENT}
                      placeholder={mustComment ? "Что случилось? Например: случайно уронил поднос" : "Необязательно"}
                      value={form.comment}
                      disabled={busy}
                      onChange={(e) => setForm((f) => (f ? { ...f, comment: e.target.value } : f))}
                    />
                  )}
                </Field>
              </>
            )}
          </>
        )}
      </EditDrawer>
      <PhotoViewer photo={viewer} onClose={() => setViewer(null)} />
      {confirmDialog}
      {discardDialog}
    </>
  );

  return { openNew, openEdit, sheet };
}
