"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { addDays } from "date-fns";
import { Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";

import { Combobox } from "@/components/finance/combobox";
import { useConfirm } from "@/components/shared/confirm-dialog";
import { useDiscardGuard } from "@/components/shared/discard-changes-dialog";
import { ActPhotos } from "@/components/shared/stock-acts/act-photos";
import { PhotoViewer, type ViewedPhoto } from "@/components/shared/stock-acts/product-photo";
import { ProductPicker } from "@/components/shared/stock-acts/product-picker";
import { usePhotoUpload } from "@/components/shared/stock-acts/use-photo-upload";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DatePicker } from "@/components/ui/date-picker";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { Field, RequiredMark } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OptionSelect } from "@/components/ui/option-select";
import { Textarea } from "@/components/ui/textarea";
import { TimePicker } from "@/components/ui/time-picker";
import { actionErrorMessage, unwrapAction, type ActionResult } from "@/lib/actions/result";
import { deploySafe, keepDraft, readKeptDraft, useDeployDraft, useRestoredDraft } from "@/lib/deploy/client";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import { formatDayMonth } from "@/lib/format/date";
import { randomUuid } from "@/lib/hall/uuid";
import type { StockActCard } from "@/lib/stock/acts/card";
import { actWhen, MAX_BACKDATE_DAYS, MAX_COMMENT, type ActFormProduct, type ActWhen } from "@/lib/stock/acts/form";
import {
  emptySupplyForm,
  MAX_SUPPLY_LINES,
  MAX_SUPPLY_NUMBER,
  readSupplyDraft,
  supplyBlocker,
  supplyFormFromCard,
  supplyFormHasInput,
  supplyFormTotals,
  supplyNumberIssue,
  supplyStore,
  supplyVatRate,
  toSupplyLines,
  type SupplyForm,
  type SupplyFormLine,
  type SupplyFormOptions,
} from "@/lib/stock/acts/supply-form";
import { formatCents, vatLabel } from "@/lib/stock/acts/supply-money";
import { postStockActAction as postStockActRaw } from "../../writeoffs/acts-actions";
import {
  findSupplyNumber,
  loadSupplyFormOptions,
  refreshSupplyDirectories,
  saveSupplyAct as saveSupplyActRaw,
} from "../supply-actions";
import { SupplyLineEditor } from "./supply-lines";

const saveSupplyAct = deploySafe(saveSupplyActRaw);
const postStockAct = deploySafe(postStockActRaw);
/** Ответ не дошёл: провелась накладная или нет, покажет список. */
const postFailed = () => ({ ok: false as const, error: "Нет ответа от сервера" });

const DEPLOY_FORM = "stock.supply";
/** Ввод новой накладной, который переживает закрытие окна. */
const KEPT_FORM = "stock.supply.kept";
const NUMBER_CHECK_DELAY_MS = 500;
const NOTICE = "rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm";

type OptionsState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; options: SupplyFormOptions }
  | { kind: "error"; message: string };

const editable = (f: SupplyForm | null) =>
  f && [f.supplierId, f.number, f.noNumber, f.when, f.storeId, f.vatRate, f.lines, f.photos, f.comment];
const sameForm = (a: SupplyForm | null, b: SupplyForm | null) => JSON.stringify(editable(a)) === JSON.stringify(editable(b));

/** Номер уже был за 30 дней: предупреждение под полем. Не проверили — молчим, сохранить можно. */
function useNumberSeen(venueId: string, form: SupplyForm | null) {
  const number = form && !form.noNumber && supplyNumberIssue(form) === null ? form.number.trim() : "";
  const actId = form?.actId ?? null;
  const [seen, setSeen] = useState<{ number: string; supplierName: string | null; at: string } | null>(null);
  useEffect(() => {
    if (!number) return;
    let active = true;
    const timer = window.setTimeout(() => {
      findSupplyNumber(venueId, number, actId)
        .then((r) => active && setSeen(r.ok && r.data ? { number, ...r.data } : null))
        .catch(() => {});
    }, NUMBER_CHECK_DELAY_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [venueId, number, actId]);
  return seen && seen.number === number ? seen : null;
}

/**
 * Форма приходной накладной: окно на весь экран телефона, боковая панель на компьютере.
 * `openNew` — новая (введённое переживает закрытие окна, обновление приложения и обрыв сети),
 * `openEdit` — правка непроведённой. Итог и кнопки закреплены снизу: итог сверяют с бумагой.
 */
export function useSupplySheet({
  venueId,
  initialOptions,
  onSaved,
}: {
  venueId: string;
  /** Уже загруженные страницей; иначе загрузятся при первом открытии. */
  initialOptions?: SupplyFormOptions;
  onSaved?: () => Promise<unknown> | void;
}): { openNew: () => void; openEdit: (card: StockActCard) => void; sheet: ReactNode } {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<SupplyForm | null>(null);
  /** Правка: форма на момент открытия — чтобы спросить «Не сохранять изменения?». */
  const [base, setBase] = useState<SupplyForm | null>(null);
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const [restoredNote, setRestoredNote] = useState(false);
  const [busy, setBusy] = useState<"save" | "post" | null>(null);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [viewer, setViewer] = useState<ViewedPhoto | null>(null);
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [state, setState] = useState<OptionsState>(
    initialOptions ? { kind: "ready", options: initialOptions } : { kind: "idle" },
  );
  const [refreshing, setRefreshing] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const editing = !!form?.actId;
  const { guard, dialog: discardDialog } = useDiscardGuard(editing && !sameForm(form, base));
  const photos = usePhotoUpload((requestKey, photo) =>
    setForm((f) => (f?.requestKey === requestKey ? { ...f, photos: [...f.photos, photo] } : f)),
  );
  const seen = useNumberSeen(venueId, open ? form : null);

  useDeployDraft(DEPLOY_FORM, open && !!form, form);
  useEffect(() => {
    if (form && !form.actId) keepDraft(KEPT_FORM, supplyFormHasInput(form) ? form : null);
  }, [form]);

  const loadOptions = useCallback(
    async (read: (venueId: string) => Promise<ActionResult<SupplyFormOptions>>) => {
      try {
        const options = unwrapAction(await read(venueId));
        setState({ kind: "ready", options });
        return options;
      } catch (e) {
        const message = actionErrorMessage(e, "Не удалось загрузить настройки накладной");
        // Прежние списки остаются в форме: обновить их не вышло, но работать можно.
        setState((s) => (s.kind === "ready" ? s : { kind: "error", message }));
        throw new Error(message);
      }
    },
    [venueId],
  );
  // Станция открыта весь день: поставщики и прошлые накладные за это время меняются.
  useEffect(() => {
    if (!open) return;
    setState((s) => (s.kind === "ready" ? s : { kind: "loading" }));
    loadOptions(loadSupplyFormOptions).catch(() => {});
  }, [open, loadOptions]);

  async function refreshSuppliers() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const before = state.kind === "ready" ? new Set(state.options.suppliers.map((s) => s.externalId)) : null;
      const next = await loadOptions(refreshSupplyDirectories);
      const added = before ? next.suppliers.filter((s) => !before.has(s.externalId)) : [];
      if (added.length > 0) toast.success(`Появились поставщики: ${added.map((s) => s.title).join(", ")}`);
      else toast.message("Список обновлён, новых поставщиков нет");
    } catch (e) {
      toast.error(actionErrorMessage(e, "Не удалось обновить список"));
    } finally {
      setRefreshing(false);
    }
  }

  const reset = useCallback((next: SupplyForm, edited: boolean, at: string) => {
    setError(null);
    setRestoredNote(false);
    setFreshKey(null);
    setForm(next);
    setBase(edited ? next : null);
    setOpenedAt(at);
  }, []);
  const clearPhotoError = photos.clearError;

  // Окно было открыто, когда приложение обновилось: открываем снова с введённым и тем же ключом.
  const [restored, dropRestored] = useRestoredDraft<unknown>(DEPLOY_FORM);
  useEffect(() => {
    if (!restored) return;
    dropRestored();
    const draft = readSupplyDraft(restored);
    if (!draft) return;
    reset(draft, draft.actId !== null, new Date().toISOString());
    setRestoredNote(true);
    setOpen(true);
  }, [restored, dropRestored, reset]);

  const formRef = useRef(form);
  useEffect(() => {
    formRef.current = form;
  });
  const openNew = useCallback(() => {
    if (busyRef.current) return;
    clearPhotoError();
    const current = formRef.current;
    const next =
      current && !current.actId ? current : (readSupplyDraft(readKeptDraft(KEPT_FORM)) ?? emptySupplyForm(randomUuid()));
    reset(next, false, new Date().toISOString());
    setOpen(true);
  }, [clearPhotoError, reset]);
  const openEdit = useCallback(
    (card: StockActCard) => {
      if (busyRef.current) return;
      clearPhotoError();
      reset(supplyFormFromCard(card, randomUuid()), true, card.occurredAt);
      setOpen(true);
    },
    [clearPhotoError, reset],
  );
  const close = () => {
    if (busyRef.current) return;
    guard(() => {
      setOpen(false);
      setRestoredNote(false);
      // Новая остаётся в форме (и в черновике): открыли снова — всё на месте.
      setForm((current) => (current?.actId ? null : current));
    });
  };

  const change = (patch: Partial<SupplyForm>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const options = state.kind === "ready" ? state.options : null;
  // Без поставщиков, ставок или складов накладную не сохранить: говорим сразу, до ввода.
  const missing = !options
    ? null
    : options.stores.length === 0
      ? "У заведения нет складов — обратитесь к управляющему"
      : options.suppliers.length === 0 || options.rates.length === 0
        ? "Поставщики и ставки НДС ещё не загружены из Quick Resto"
        : null;
  const ready = options && !missing ? options : null;
  const storeId = form && ready ? supplyStore(form, ready) : null;
  const rate = form && ready ? supplyVatRate(form, ready) : null;
  const totals = form ? supplyFormTotals(form, rate) : null;
  const blocker = !form
    ? null
    : photos.uploading > 0
      ? "Дождитесь загрузки фото"
      : !ready
        ? null
        : supplyBlocker(form, ready, Date.now());
  const shownWhen = form?.when ?? (ready ? actWhen(form?.occurredAt ?? openedAt ?? new Date(), ready.timezone) : null);
  const setWhen = (patch: Partial<ActWhen>) => shownWhen && change({ when: { ...shownWhen, ...patch } });

  const pickProduct = (product: ActFormProduct) => {
    const key = randomUuid();
    setFreshKey(key);
    setForm((f) => (f ? { ...f, lines: [...f.lines, { key, product, quantity: "", amount: "", vatRate: null }] } : f));
  };
  const updateLine = (next: SupplyFormLine) =>
    setForm((f) => (f ? { ...f, lines: f.lines.map((l) => (l.key === next.key ? next : l)) } : f));

  /** `andPost` — ещё и провести. Не провелась — накладная сохранена и ждёт проведения в списке. */
  async function submit(andPost: boolean) {
    if (!form || !ready || busyRef.current || blocker || storeId === null || rate === null || !form.supplierId) return;
    busyRef.current = true;
    setBusy(andPost ? "post" : "save");
    setError(null);
    try {
      const saved = unwrapAction(
        await saveSupplyAct({
          venueId,
          actId: form.actId,
          revision: form.revision,
          requestKey: form.requestKey,
          supplierId: form.supplierId,
          number: form.noNumber ? "" : form.number,
          storeId,
          when: form.when,
          comment: form.comment.trim() || null,
          photoFileIds: form.photos.map((p) => p.fileId),
          lines: toSupplyLines(form, rate),
        }),
      );
      if (!form.actId) keepDraft(KEPT_FORM, null);
      if (saved.changed) {
        // Прошлый ответ не дошёл, а ввод с тех пор поправили: записан прежний. Не проводим и не закрываем.
        setForm({ ...form, actId: saved.id, revision: saved.revision, requestKey: randomUuid(), storeId, vatRate: rate });
        setError("Накладная уже сохранена с прежними данными. Проверьте и сохраните ещё раз — запишем исправления");
        await onSaved?.();
        return;
      }
      const posted =
        andPost && saved.status === "pending" ? await postStockAct(saved.id, saved.revision, null).catch(postFailed) : null;
      setOpen(false);
      setForm(null);
      setBase(null);
      setRestoredNote(false);
      if (posted?.ok) {
        toast.success("Накладная проведена");
        if (posted.data.notice) toast.message(posted.data.notice);
      } else if (posted)
        toast.error("Накладная сохранена, но не проведена", {
          description: `${posted.error}. Откройте её в списке и проведите ещё раз`,
        });
      else if (["pending", "posting", "posted"].includes(saved.status))
        toast.success(
          saved.repeated
            ? "Эта накладная уже была отправлена"
            : form.actId
              ? "Накладная сохранена"
              : "Готово, накладная ждёт проведения",
        );
      else
        toast.warning("Накладная сохранена, но не отправлена в Quick Resto", {
          description: saved.error ?? "Отправим ещё раз автоматически. Вносить заново не нужно",
        });
      await onSaved?.();
    } catch (e) {
      setError(actionErrorMessage(e, "Нет связи с сервером. Нажмите ещё раз — вторая такая же накладная не появится"));
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }

  async function clearForm() {
    if (!form || form.actId) return;
    const sure = await confirm({
      title: "Очистить форму?",
      description: "Поставщик, позиции, фото и комментарий уберутся из формы",
      confirmLabel: "Очистить форму",
      tone: "destructive",
    });
    if (!sure) return;
    clearPhotoError();
    reset(emptySupplyForm(randomUuid()), false, new Date().toISOString());
  }

  const locked = busy !== null;
  const now = new Date();
  const refreshButton = (
    <Button type="button" variant="outline" size="sm" className="shrink-0" disabled={refreshing || locked} onClick={() => void refreshSuppliers()}>
      <RefreshCw className={refreshing ? "animate-spin motion-reduce:animate-none" : undefined} />
      Обновить
    </Button>
  );

  const sheet = (
    <>
      <EditDrawer
        open={open && !!form}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title={editing ? "Изменение накладной" : "Новая накладная"}
        footer={
          <div className="flex w-full flex-col gap-3">
            {totals && form && form.lines.length > 0 && (
              <dl className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5" aria-live="polite">
                <div className="flex items-baseline gap-2">
                  <dt className="text-sm text-muted-foreground">Всего</dt>
                  <dd className="text-lg font-semibold tabular-nums">{formatCents(totals.amountCents)}</dd>
                </div>
                {totals.vatCents !== null && (
                  <div className="flex items-baseline gap-1.5 text-[13px] text-muted-foreground">
                    <dt>{totals.vatCents ? "в том числе НДС" : "без НДС"}</dt>
                    {totals.vatCents > 0 && <dd className="tabular-nums">{formatCents(totals.vatCents)}</dd>}
                  </div>
                )}
              </dl>
            )}
            {error ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : blocker ? (
              <p className="text-xs text-muted-foreground">{blocker}</p>
            ) : null}
            <div className="flex justify-end gap-2">
              {!editing && ready && form && supplyFormHasInput(form) && (
                <Button type="button" variant="ghost" className="mr-auto text-muted-foreground" disabled={locked} onClick={() => void clearForm()}>
                  Очистить
                </Button>
              )}
              {ready?.canPost ? (
                // Кто проводит, тому ждать некого. Закрыть — крестиком: трём кнопкам на телефоне тесно.
                <>
                  <Button
                    type="button"
                    variant="outline"
                    status={busy === "save" ? "pending" : "idle"}
                    disabled={locked || !!blocker}
                    onClick={() => void submit(false)}
                  >
                    Сохранить
                  </Button>
                  <Button
                    type="button"
                    className="min-w-32"
                    status={busy === "post" ? "pending" : "idle"}
                    disabled={locked || !!blocker}
                    aria-label="Сохранить и провести"
                    onClick={() => void submit(true)}
                  >
                    <span className="sm:hidden">Провести</span>
                    <span className="hidden sm:inline">Сохранить и провести</span>
                  </Button>
                </>
              ) : (
                <>
                  <Button type="button" variant="outline" disabled={locked} onClick={close}>
                    {editing ? "Отмена" : "Закрыть"}
                  </Button>
                  <Button
                    type="button"
                    className="min-w-32"
                    status={busy === "save" ? "pending" : "idle"}
                    disabled={locked || !ready || !!blocker}
                    onClick={() => void submit(false)}
                  >
                    {editing ? "Сохранить" : "Отправить"}
                  </Button>
                </>
              )}
            </div>
          </div>
        }
      >
        {restoredNote && !error && (
          <p role="status" className={NOTICE}>
            {RESTORED_TEXT}
          </p>
        )}
        {state.kind === "error" && (
          <div role="alert" className={`${NOTICE} flex items-center justify-between gap-3`}>
            <p>{state.message}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={() => {
                setState({ kind: "loading" });
                loadOptions(loadSupplyFormOptions).catch(() => {});
              }}
            >
              Повторить
            </Button>
          </div>
        )}
        {missing && (
          <div role="status" className={`${NOTICE} flex items-center justify-between gap-3`}>
            <p>{missing}</p>
            {options && options.stores.length > 0 && refreshButton}
          </div>
        )}
        {(state.kind === "loading" || state.kind === "idle") && (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            Загружаем поставщиков и склады
          </p>
        )}
        {form && ready && (
          <>
            <div className="space-y-2">
              <Field label="Поставщик" required>
                {(control) => (
                  <Combobox
                    {...control}
                    options={ready.suppliers.map((s) => ({
                      value: s.externalId,
                      label: s.title,
                      hint: s.recent ? "Недавно привозил" : undefined,
                    }))}
                    value={form.supplierId}
                    onChange={(supplierId) => change({ supplierId })}
                    placeholder="Выберите поставщика"
                    searchPlaceholder="Найти поставщика"
                    emptyText="Такого поставщика нет"
                    // Длинное имя переносится: по обрезанному поставщиков не различить.
                    triggerClassName="h-auto min-h-10 whitespace-normal px-3 py-2 [&>span]:overflow-visible [&>span]:whitespace-normal [&>span]:break-words"
                    disabled={locked}
                  />
                )}
              </Field>
              {!form.supplierId && (
                <div className="flex items-center justify-between gap-3">
                  <p className="text-xs text-muted-foreground">
                    Нет в списке? Добавьте поставщика в Quick Resto и обновите список
                  </p>
                  {refreshButton}
                </div>
              )}
            </div>
            <div className="space-y-2">
              <Field label="Номер накладной" required={!form.noNumber}>
                {(control) => (
                  <Input
                    {...control}
                    value={form.noNumber ? "" : form.number}
                    placeholder={form.noNumber ? "Номер даст Quick Resto" : "Как в бумаге"}
                    autoComplete="off"
                    maxLength={MAX_SUPPLY_NUMBER}
                    disabled={locked || form.noNumber}
                    onChange={(e) => change({ number: e.target.value })}
                  />
                )}
              </Field>
              <Label className="flex min-h-8 w-fit cursor-pointer items-center gap-2 font-normal">
                <Checkbox
                  checked={form.noNumber}
                  disabled={locked}
                  onCheckedChange={(v) => change({ noNumber: v === true })}
                />
                Без номера
              </Label>
              {seen && (
                <p role="status" className="text-xs text-amber-700 dark:text-amber-400">
                  Накладная с этим номером уже есть: {seen.supplierName ?? "поставщик не указан"},{" "}
                  {formatDayMonth(actWhen(seen.at, ready.timezone).date)}. Проверьте, не внесли ли её раньше
                </p>
              )}
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_7.5rem] gap-x-3 gap-y-5">
              <Field label="Дата">
                {(control) => (
                  <DatePicker
                    {...control}
                    value={shownWhen?.date ?? ""}
                    clearable={false}
                    disabled={locked}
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
                    disabled={locked}
                    onChange={(time) => time && setWhen({ time })}
                  />
                )}
              </Field>
              <Field label="Склад" required>
                {(control) => (
                  <OptionSelect
                    {...control}
                    value={storeId === null ? "" : String(storeId)}
                    placeholder="Выберите склад"
                    disabled={locked}
                    onValueChange={(v) => change({ storeId: v ? Number(v) : null })}
                    options={ready.stores.map((s) => ({ value: String(s.externalId), label: s.title }))}
                  />
                )}
              </Field>
              <Field label="НДС" required>
                {(control) => (
                  <OptionSelect
                    {...control}
                    value={rate === null ? "" : String(rate)}
                    placeholder="Ставка"
                    disabled={locked}
                    onValueChange={(v) => {
                      const vatRate = Number(v);
                      change({
                        vatRate,
                        // Строка со своей ставкой, равной новой общей, снова идёт вслед за общей.
                        lines: form.lines.map((l) => (l.vatRate === vatRate ? { ...l, vatRate: null } : l)),
                      });
                    }}
                    options={ready.rates.map((r) => ({ value: String(r), label: vatLabel(r) }))}
                  />
                )}
              </Field>
            </div>
            <div role="group" aria-label="Позиции" className="space-y-2">
              <div className="space-y-1">
                <p className="text-sm font-medium leading-none">
                  Что привезли
                  <RequiredMark />
                </p>
                <p className="text-xs text-muted-foreground">Суммы — с НДС, как в строке накладной</p>
              </div>
              {form.lines.length > 0 && (
                <ul className="divide-y divide-border" aria-label="Позиции накладной">
                  {form.lines.map((line) => (
                    <SupplyLineEditor
                      key={line.key}
                      line={line}
                      rate={rate}
                      rates={ready.rates}
                      disabled={locked}
                      focusQuantity={line.key === freshKey}
                      onChange={updateLine}
                      onRemove={() => setForm((f) => (f ? { ...f, lines: f.lines.filter((l) => l.key !== line.key) } : f))}
                      onDone={() => pickerRef.current?.querySelector("input")?.focus()}
                      onOpenPhoto={setViewer}
                    />
                  ))}
                </ul>
              )}
              {form.lines.length < MAX_SUPPLY_LINES ? (
                <div ref={pickerRef}>
                  <ProductPicker
                    venueId={venueId}
                    mode="supply"
                    placeholder={form.lines.length > 0 ? "Добавить ещё позицию" : "Найти ингредиент"}
                    disabled={locked}
                    onPick={pickProduct}
                    onOpenPhoto={setViewer}
                  />
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  В одной накладной — не больше {MAX_SUPPLY_LINES} позиций. Остальные внесите второй
                </p>
              )}
            </div>
            <ActPhotos
              photos={form.photos}
              uploading={photos.uploading}
              required={false}
              error={photos.error}
              disabled={locked}
              onAdd={(files) => void photos.upload(form.requestKey, files)}
              onRemove={(fileId) =>
                setForm((f) => (f ? { ...f, photos: f.photos.filter((p) => p.fileId !== fileId) } : f))
              }
              onOpen={setViewer}
            />
            <Field label="Комментарий">
              {(control) => (
                <Textarea
                  {...control}
                  rows={3}
                  maxLength={MAX_COMMENT}
                  placeholder="Необязательно"
                  value={form.comment}
                  disabled={locked}
                  onChange={(e) => change({ comment: e.target.value })}
                />
              )}
            </Field>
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
