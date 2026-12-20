"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Eraser, Plus } from "lucide-react";
import { toast } from "sonner";

import { useConfirm } from "@/components/shared/confirm-dialog";
import { useDiscardGuard } from "@/components/shared/discard-changes-dialog";
import { SegmentSwitch } from "@/components/shared/segment-switch";
import { Button } from "@/components/ui/button";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { unwrapAction } from "@/lib/actions/result";
import { deploySafe, keepDraft, readKeptDraft, useDeployDraft, useRestoredDraft } from "@/lib/deploy/client";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import { formatDayMonthTime } from "@/lib/format/date";
import { randomUuid } from "@/lib/hall/uuid";
import {
  ACT_KIND_LABEL,
  cookingLineIssue,
  cookingPreviewRequest,
  currentCookingPreview,
  emptyForm,
  emptyLine,
  formHasInput,
  MAX_COMMENT,
  MAX_LINES,
  meaningfulLines,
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
  type ActFormPhoto,
  type ActFormSetup,
  type ActKind,
  type CookingLineIssue,
  type CookingPreviewState,
} from "@/lib/stock/acts/form";
import type { StockActCard } from "@/lib/stock/acts/card";
import {
  loadActFormOptions,
  previewCooking,
  saveStockAct as saveStockActRaw,
  uploadStockActPhoto as uploadStockActPhotoRaw,
} from "@/app/(dashboard)/documents/writeoffs/acts-actions";
import { ActLineEditor } from "./act-line-editor";
import { compressActPhoto } from "./compress-photo";

// Пишущие действия — через `deploySafe`: «старая страница» перезагружает экран, форма
// возвращается из черновика с тем же ключом запроса (повтор не создаст второй акт).
const saveStockAct = deploySafe(saveStockActRaw);
const uploadStockActPhoto = deploySafe(uploadStockActPhotoRaw);

/** Черновик открытой формы на время выкатки (`useDeployDraft`). */
const DEPLOY_FORM = "stock.act";
/** Ввод новой формы, который переживает закрытие окна (не правка своего акта). */
const KEPT_FORM = "stock.act.kept";
/** Состав приготовления считается после паузы в вводе позиции или количества. */
const PREVIEW_DELAY_MS = 600;
const KIND_OPTIONS = (["writeoff", "cooking"] as const).map((value) => ({ value, label: ACT_KIND_LABEL[value] }));

export type StockActSaved = { id: string; revision: number; status: string; repeated: boolean };

function formFromCard(card: StockActCard): ActForm {
  return {
    requestKey: randomUuid(),
    kind: card.kind === "cooking" ? "cooking" : "writeoff",
    actId: card.id,
    revision: card.revision,
    comment: card.comment ?? "",
    lines: card.lines.map((l) => ({
      key: l.id,
      product: { id: l.productId, name: l.name, unitName: l.unitName, groupName: null, photoUrl: l.catalogPhotoUrl },
      quantity: quantityText(l.quantity),
      reasonExternalId: l.reasonExternalId,
      myFault: l.myFault,
      photos: l.lineFiles,
    })),
  };
}

const sameForm = (a: ActForm | null, b: ActForm | null) =>
  JSON.stringify(a && { lines: a.lines, comment: a.comment }) === JSON.stringify(b && { lines: b.lines, comment: b.comment });

/**
 * Форма акта списания или приготовления: окно на весь экран телефона, боковая панель на
 * компьютере. Вид выбирается переключателем вверху (у своего акта не меняется).
 * `openNew` — новый акт (введённое переживает закрытие окна, обновление приложения и
 * сбой сети), `openEdit` — правка своего непроведённого акта. После сохранения —
 * `onSaved`, где экран перечитывает «Мои акты» серверным действием.
 */
export function useStockActSheet({
  venueId,
  initialSetup,
  onSaved,
}: {
  venueId: string;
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
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState<Record<string, number>>({});
  const [photoErrors, setPhotoErrors] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<
    { kind: "ready"; setup: ActFormSetup } | { kind: "loading" } | { kind: "error"; message: string } | { kind: "idle" }
  >(initialSetup ? { kind: "ready", setup: initialSetup } : { kind: "idle" });
  const { confirm, dialog: confirmDialog } = useConfirm();
  const editing = !!form?.actId;
  const dirtyEdit = editing && !sameForm(form, base);
  const { guard, dialog: discardDialog } = useDiscardGuard(dirtyEdit);

  // Пока окно открыто — черновик на случай выкатки; ввод нового акта — ещё и после закрытия.
  useDeployDraft(DEPLOY_FORM, open && !!form, form);
  useEffect(() => {
    if (form && !form.actId) keepDraft(KEPT_FORM, formHasInput(form) ? form : null);
  }, [form]);

  const loadReasons = useCallback(() => {
    setReasons({ kind: "loading" });
    loadActFormOptions(venueId)
      .then(unwrapAction)
      .then((r) => setReasons({ kind: "ready", setup: { reasons: r.reasons, storeConfigured: r.storeConfigured } }))
      .catch((e: unknown) =>
        setReasons({ kind: "error", message: e instanceof Error ? e.message : "Не удалось загрузить причины списания" }),
      );
  }, [venueId]);
  useEffect(() => {
    if (open && reasons.kind === "idle") loadReasons();
  }, [open, reasons.kind, loadReasons]);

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
  const [restored, dropRestored] = useRestoredDraft<unknown>(DEPLOY_FORM);
  useEffect(() => {
    if (!restored) return;
    dropRestored();
    const draft = readFormDraft(restored);
    if (!draft) return;
    setForm(draft);
    setBase(draft.actId ? draft : null);
    setPreview(null);
    setOpenedAt(new Date().toISOString());
    setRestoredNote(true);
    setError(null);
    setOpen(true);
  }, [restored, dropRestored]);

  const reset = () => {
    setError(null);
    setRestoredNote(false);
    setPhotoErrors({});
    setPreview(null);
    setOpenedAt(new Date().toISOString());
  };

  const openNew = useCallback(() => {
    if (busyRef.current) return;
    reset();
    setBase(null);
    setForm((current) => {
      if (current && !current.actId) return current;
      return readFormDraft(readKeptDraft(KEPT_FORM)) ?? emptyForm(randomUuid(), randomUuid());
    });
    setOpen(true);
  }, []);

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

  const updateLine = (key: string, next: ActFormLine) =>
    setForm((f) => (f ? { ...f, lines: f.lines.map((l) => (l.key === key ? next : l)) } : f));

  async function addPhotos(key: string, files: File[]) {
    setPhotoErrors((e) => ({ ...e, [key]: "" }));
    for (const file of files) {
      setUploading((u) => ({ ...u, [key]: (u[key] ?? 0) + 1 }));
      try {
        const compressed = await compressActPhoto(file);
        const data = new FormData();
        data.append("file", compressed);
        const photo: ActFormPhoto = unwrapAction(await uploadStockActPhoto(data));
        setForm((f) =>
          f
            ? {
                ...f,
                lines: f.lines.map((l) =>
                  l.key === key ? { ...l, photos: [...l.photos, { fileId: photo.fileId, url: photo.url }] } : l,
                ),
              }
            : f,
        );
      } catch (e) {
        setPhotoErrors((x) => ({ ...x, [key]: e instanceof Error ? e.message : "Не удалось загрузить фотографию" }));
      } finally {
        setUploading((u) => ({ ...u, [key]: Math.max(0, (u[key] ?? 1) - 1) }));
      }
    }
  }

  const kind: ActKind = form?.kind ?? "writeoff";
  const cooking = kind === "cooking";
  const reasonList = reasons.kind === "ready" ? reasons.setup.reasons : [];
  // Вид не настроен (нет склада, у списания — ещё и причин): позиции не показываем вовсе —
  // заполненное всё равно не сохранится.
  const notConfigured = reasons.kind === "ready" ? setupBlocker(reasons.setup, kind) : null;
  const uploadingTotal = Object.values(uploading).reduce((a, b) => a + b, 0);
  const shownPreview = form && cooking ? currentCookingPreview(form, preview) : null;
  const blocker = !form
    ? null
    : notConfigured
      ? notConfigured
      : uploadingTotal > 0
        ? "Дождитесь загрузки фото"
        : reasons.kind !== "ready"
          ? reasons.kind === "error"
            ? cooking
              ? "Не загрузились настройки приготовления"
              : "Не загрузились причины списания"
            : cooking
              ? "Загружаем настройки приготовления"
              : "Загружаем причины списания"
          : submitBlocker(form, reasonList, preview);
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

  async function submit() {
    if (!form || busyRef.current || blocker) return;
    busyRef.current = true;
    setBusy(true);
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
          lines: toSaveLines(form),
        }),
      );
      if (!form.actId) keepDraft(KEPT_FORM, null);
      setOpen(false);
      setForm(null);
      setBase(null);
      setRestoredNote(false);
      if (saved.status === "pending" || saved.status === "posting" || saved.status === "posted")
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
          description: "Отправим ещё раз автоматически. Можно не оформлять заново",
        });
      await onSaved?.(saved);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось сохранить акт");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function clearForm() {
    if (!form || form.actId) return;
    if (
      !(await confirm({
        title: "Очистить форму?",
        description: "Позиции, фото и комментарий уберутся из формы",
        confirmLabel: "Очистить форму",
        tone: "destructive",
      }))
    )
      return;
    reset();
    setForm(emptyForm(randomUuid(), randomUuid(), form.kind));
  }

  /**
   * Смена вида: позиции другого вида не подходят (у приготовления нет причин, другие
   * позиции), поэтому форма начинается заново — с вопросом, если терять есть что.
   * Комментарий остаётся. Новый ключ запроса: это уже другой акт.
   */
  async function changeKind(next: ActKind) {
    if (!form || form.actId || busyRef.current || next === form.kind) return;
    if (
      meaningfulLines(form.lines).length > 0 &&
      !(await confirm({
        title: next === "cooking" ? "Перейти к приготовлению?" : "Перейти к списанию?",
        description: "Позиции и фото уберутся из формы, комментарий останется",
        confirmLabel: next === "cooking" ? "К приготовлению" : "К списанию",
        tone: "destructive",
      }))
    )
      return;
    reset();
    setForm((f) =>
      f && !f.actId ? { ...emptyForm(randomUuid(), randomUuid(), next), comment: f.comment } : f,
    );
  }

  const shownLines = form?.lines ?? [];
  const canAddLine = shownLines.length < MAX_LINES;
  const title = editing ? (cooking ? "Изменение приготовления" : "Изменение списания") : ACT_KIND_LABEL[kind];
  const description = formatDayMonthTime(openedAt) ?? undefined;

  const sheet = (
    <>
      <EditDrawer
        open={open && !!form}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title={title}
        description={description}
        headerActions={
          !editing && !notConfigured && form && formHasInput(form) ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="touch-target size-8 text-muted-foreground"
              aria-label="Очистить форму"
              data-tip="Очистить форму"
              disabled={busy}
              onClick={() => void clearForm()}
            >
              <Eraser />
            </Button>
          ) : null
        }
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
                {editing ? "Сохранить" : "Отправить"}
              </Button>
            </div>
          </div>
        }
      >
        {form && (
          <>
            <SegmentSwitch<ActKind>
              ariaLabel="Вид акта"
              value={form.kind}
              // У своего акта вид не меняется: другой вариант бледнее.
              options={
                editing
                  ? KIND_OPTIONS.map((o) =>
                      o.value === form.kind ? o : { ...o, disabled: true },
                    )
                  : KIND_OPTIONS
              }
              onChange={(next) => void changeKind(next)}
              disabled={busy || editing}
              className="flex w-full"
              buttonClassName="flex-1 text-sm"
            />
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
                <div className="divide-y divide-border">
                  {shownLines.map((line, i) => (
                    <ActLineEditor
                      key={line.key}
                      index={i}
                      kind={kind}
                      line={line}
                      venueId={venueId}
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
                      onRecompute={recompute}
                      reasons={reasonList}
                      reasonsLoading={reasons.kind === "loading" || reasons.kind === "idle"}
                      uploading={uploading[line.key] ?? 0}
                      photoError={photoErrors[line.key] || null}
                      disabled={busy}
                      canRemove={shownLines.length > 1}
                      onChange={(next) => updateLine(line.key, next)}
                      onRemove={() =>
                        setForm((f) => (f ? { ...f, lines: f.lines.filter((l) => l.key !== line.key) } : f))
                      }
                      onAddPhotos={(files) => void addPhotos(line.key, files)}
                    />
                  ))}
                </div>
                {canAddLine && (
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    disabled={busy}
                    onClick={() => setForm((f) => (f ? { ...f, lines: [...f.lines, emptyLine(randomUuid())] } : f))}
                  >
                    <Plus />
                    Ещё позиция
                  </Button>
                )}
                <Field label="Комментарий">
                  {(control) => (
                    <Textarea
                      {...control}
                      rows={2}
                      maxLength={MAX_COMMENT}
                      value={form.comment}
                      disabled={busy}
                      placeholder="Необязательно"
                      onChange={(e) => setForm((f) => (f ? { ...f, comment: e.target.value } : f))}
                    />
                  )}
                </Field>
              </>
            )}
          </>
        )}
      </EditDrawer>
      {confirmDialog}
      {discardDialog}
    </>
  );

  return { openNew, openEdit, sheet };
}
