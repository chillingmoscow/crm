"use client";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { useDiscardGuard } from "@/components/shared/discard-changes-dialog";
import { formatRub } from "@/components/shared/money";
import { SegmentSwitch } from "@/components/shared/segment-switch";
import { unwrapAction } from "@/lib/actions/result";
import { deploySafe, useDeployDraft, useRestoredDraft } from "@/lib/deploy/client";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import { formatCount } from "@/lib/sales/format";
import type { CheckPosition, DayExclusion } from "@/lib/sales/types";
import {
  excludeFromPayroll,
  loadCheckPositions,
  loadDayExclusions,
  restoreToPayroll,
} from "../actions";

const exclude = deploySafe(excludeFromPayroll);
const restore = deploySafe(restoreToPayroll);
const money = (n: number) => formatRub(n, { fraction: "auto" });
const text = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const sum = (rows: { amount: number }[]) => rows.reduce((s, r) => s + r.amount, 0);
const count = (rows: { quantity: number }[]) => rows.reduce((s, r) => s + r.quantity, 0);

type Part = "bar" | "hookah";
type Draft = { order: string; lines: number[]; part: Part; reason: string };

/** Исключения одного чека с одной причиной — одна запись в блоке. */
function groupExclusions(rows: DayExclusion[]) {
  const groups = new Map<string, DayExclusion[]>();
  for (const r of rows) {
    const key = `${r.order_id}:${r.reason}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.entries()].map(([key, items]) => ({ key, items }));
}
function titles(items: DayExclusion[]) {
  const byTitle = new Map<string, number>();
  for (const i of items) byTitle.set(i.title, (byTitle.get(i.title) ?? 0) + i.quantity);
  return [...byTitle.entries()].map(([title, n]) => `${title}: ${formatCount(n)} шт.`);
}

/**
 * Блок «Не учитывается в оплате труда»: позиции чеков, за которые не
 * начисляются процент с продаж и допродажи. Оборот смены они не меняют.
 */
export function DayExclusions({
  dayId,
  canExclude,
  onChanged,
}: {
  dayId: string;
  canExclude: boolean;
  onChanged: () => void;
}) {
  const [rows, setRows] = useState<DayExclusion[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [returning, setReturning] = useState<DayExclusion[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, dropDraft] = useRestoredDraft<Draft>(`sales.payroll-exclusion.${dayId}`);

  useEffect(() => {
    let live = true;
    loadDayExclusions(dayId)
      .then(unwrapAction)
      .then((v) => {
        if (live) setRows(v);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [dayId]);
  // Форма была открыта, когда приложение обновилось: возвращаем её с вводом.
  useEffect(() => {
    if (draft && canExclude) setOpen(true);
  }, [draft, canExclude]);

  const changed = (next: DayExclusion[], message: string) => {
    setRows(next);
    setFailed(false);
    toast.success(message);
    onChanged();
  };
  const giveBack = async () => {
    if (!returning) return;
    setBusy(true);
    try {
      const next = unwrapAction(await restore(dayId, returning.map((r) => r.id)));
      setReturning(null);
      changed(next, "Позиции возвращены. Зарплата дня пересчитается");
    } catch (e) {
      toast.error(text(e, "Не удалось вернуть позиции"));
    } finally {
      setBusy(false);
    }
  };

  // Без права и без исключений блок не нужен.
  if (!canExclude && !failed && !rows?.length) return null;
  return (
    <section className="flex flex-col gap-4 rounded-[14px] border bg-card p-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">Не учитывается в оплате труда</h2>
        {canExclude && (
          <button
            type="button"
            className="text-[13px] font-medium text-brand transition-colors hover:text-brand/80"
            onClick={() => setOpen(true)}
          >
            Исключить позиции
          </button>
        )}
      </header>
      {failed ? (
        <p role="alert" className="text-sm text-destructive">
          Не удалось загрузить исключённые позиции. Откройте смену ещё раз
        </p>
      ) : rows === null ? (
        <Skeleton className="h-10 w-full" />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Все позиции смены входят в процент с продаж и допродажи
        </p>
      ) : (
        <>
          <ul className="divide-y">
            {groupExclusions(rows).map(({ key, items }) => (
              <li key={key} className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 space-y-1 text-sm">
                  <p className="font-medium">
                    Чек № {items[0].order_id}
                    <span className="block font-normal text-muted-foreground">
                      {money(sum(items))} из базы процента
                    </span>
                  </p>
                  {titles(items).map((t) => (
                    <p key={t} className="break-words">{t}</p>
                  ))}
                  <p className="break-words text-muted-foreground">Причина: {items[0].reason}</p>
                </div>
                {canExclude && (
                  <Button variant="outline" size="sm" className="shrink-0" onClick={() => setReturning(items)}>
                    Вернуть
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <p className="text-[13px] text-muted-foreground">
            Оборот, чаевые и статистика смены от этого не меняются
          </p>
        </>
      )}
      {canExclude && open && (
        <ExcludeDrawer
          dayId={dayId}
          initial={draft}
          onClose={() => {
            setOpen(false);
            dropDraft();
          }}
          onSaved={(next) => {
            setOpen(false);
            dropDraft();
            changed(next, "Позиции исключены. Зарплата дня пересчитается");
          }}
        />
      )}
      <ConfirmDialog
        open={returning !== null}
        onOpenChange={(v) => !v && !busy && setReturning(null)}
        title="Вернуть позиции в оплату труда?"
        description={
          returning
            ? `Чек № ${returning[0].order_id}: ${formatCount(count(returning))} шт. на ${money(sum(returning))} снова войдут в процент с продаж и допродажи`
            : undefined
        }
        confirmLabel="Вернуть"
        pendingLabel="Возвращаем…"
        busy={busy}
        onConfirm={() => void giveBack()}
      />
    </section>
  );
}

function ExcludeDrawer({
  dayId,
  initial,
  onClose,
  onSaved,
}: {
  dayId: string;
  initial: Draft | null;
  onClose: () => void;
  onSaved: (rows: DayExclusion[]) => void;
}) {
  const [order, setOrder] = useState(initial?.order ?? "");
  /** Чек, позиции которого показаны: номер в поле уже могли поменять. */
  const [shown, setShown] = useState<{ order: number; positions: CheckPosition[] } | null>(null);
  const [lines, setLines] = useState<number[]>(initial?.lines ?? []);
  const [part, setPart] = useState<Part>(initial?.part ?? "bar");
  const [reason, setReason] = useState(initial?.reason ?? "");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  useDeployDraft(`sales.payroll-exclusion.${dayId}`, true, { order, lines, part, reason } satisfies Draft);
  const { guard, dialog } = useDiscardGuard(lines.length > 0 || reason.trim() !== "", "Выбранные позиции не будут исключены");

  const find = async (keep: number[] = []) => {
    const n = Number(order.replace(/[\s№#]/g, ""));
    setError(null);
    if (!Number.isInteger(n) || n <= 0) {
      setError("Введите номер чека");
      return;
    }
    setLoading(true);
    try {
      const positions = unwrapAction(await loadCheckPositions(dayId, n));
      setShown({ order: n, positions });
      setSearch("");
      setLines(keep.filter((l) => positions.some((p) => p.line === l && !p.excluded)));
    } catch (e) {
      setShown(null);
      setLines([]);
      setError(text(e, "Не удалось загрузить чек"));
    } finally {
      setLoading(false);
    }
  };
  const findRef = useRef(find);
  findRef.current = find;
  // Возвращённый черновик: позиции чека перечитываем, выбор сохраняем.
  useEffect(() => {
    if (initial?.order) void findRef.current(initial.lines);
  }, [initial]);

  const chosen = shown?.positions.filter((p) => lines.includes(p.line)) ?? [];
  // Чек мероприятия — сотни строк: ищем и по модификаторам, выбранное не теряется.
  const query = search.trim().toLowerCase();
  const visible =
    shown?.positions.filter((p) =>
      [p.title, ...p.modifiers.map((m) => m.title)].some((t) => t.toLowerCase().includes(query)),
    ) ?? [];
  const reasonError = reason.trim().length < 3 ? "Напишите причину, не короче 3 символов" : null;
  const save = async () => {
    setShowErrors(true);
    setError(null);
    if (!shown || !chosen.length) {
      setError("Выберите позиции чека");
      return;
    }
    if (reasonError) {
      requestAnimationFrame(() => document.getElementById("exclusion-reason")?.focus());
      return;
    }
    setSaving(true);
    try {
      onSaved(
        unwrapAction(
          await exclude({ dayId, orderId: shown.order, lines: chosen.map((p) => p.line), part, reason: reason.trim() }),
        ),
      );
    } catch (e) {
      setError(text(e, "Не удалось исключить позиции"));
      setSaving(false);
    }
  };
  const close = () => {
    if (!saving) guard(onClose);
  };

  return (
    <>
      <EditDrawer
        open
        onOpenChange={(v) => !v && close()}
        title="Исключить из оплаты труда"
        description="За выбранные позиции не начислятся процент с продаж и допродажи. Оборот смены не изменится"
        footer={
          <>
            <Button variant="outline" disabled={saving} onClick={close}>
              Отмена
            </Button>
            <Button disabled={saving || loading || !chosen.length} onClick={() => void save()}>
              {saving ? "Сохраняем…" : "Исключить"}
            </Button>
          </>
        }
      >
        {initial && (
          <p role="status" className="text-sm text-amber-700 dark:text-amber-400">
            {RESTORED_TEXT}
          </p>
        )}
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void find();
          }}
        >
          <Field id="exclusion-order" label="Номер чека" className="min-w-0 flex-1">
            {(control) => (
              <Input
                {...control}
                inputMode="numeric"
                autoComplete="off"
                placeholder="Например, 12345"
                value={order}
                disabled={saving}
                onChange={(e) => setOrder(e.target.value)}
              />
            )}
          </Field>
          <Button type="submit" variant="outline" disabled={loading || saving}>
            {loading ? "Ищем…" : "Показать"}
          </Button>
        </form>
        {shown && (
          <DrawerSection
            title={`Позиции чека № ${shown.order}`}
            description="Сумма с модификаторами, без сервисного сбора"
          >
            {shown.positions.length === 0 ? (
              <p className="text-sm text-muted-foreground">В чеке нет позиций для оплаты труда</p>
            ) : (
              <>
                {shown.positions.length > 10 && (
                  <Input
                    aria-label="Найти позицию"
                    placeholder="Найти позицию"
                    autoComplete="off"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                )}
                {visible.length === 0 && (
                  <p className="text-sm text-muted-foreground">Ничего не нашлось</p>
                )}
              <ul className={visible.length ? "overflow-hidden rounded-lg border" : "hidden"}>
                {visible.map((p) => {
                  const id = `exclusion-line-${p.line}`;
                  return (
                    <li key={p.line} className="border-b last:border-b-0">
                      <label
                        htmlFor={id}
                        className={`flex items-start gap-3 px-4 py-3 text-sm ${p.excluded ? "opacity-60" : "cursor-pointer hover:bg-accent/50"}`}
                      >
                        <Checkbox
                          id={id}
                          className="mt-0.5"
                          checked={p.excluded || lines.includes(p.line)}
                          disabled={p.excluded || saving}
                          onCheckedChange={(v) =>
                            setLines((old) => (v === true ? [...old, p.line] : old.filter((l) => l !== p.line)))
                          }
                        />
                        <span className="min-w-0 flex-1 space-y-0.5">
                          <span className="block break-words font-medium">
                            {p.title}, {formatCount(p.quantity)} шт.
                          </span>
                          <span className="block break-words text-[13px] text-muted-foreground">
                            {p.excluded
                              ? "Уже исключено"
                              : p.modifiers.length
                                ? p.modifiers.map((m) => `${m.title}: ${formatCount(m.quantity)}`).join(", ")
                                : "Без модификаторов"}
                          </span>
                        </span>
                        <span className="shrink-0 tabular-nums">{money(p.amount)}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              </>
            )}
          </DrawerSection>
        )}
        {chosen.length > 0 && (
          <>
            <p role="status" className="text-sm font-medium">
              Выбрано: {formatCount(count(chosen))} шт. на {money(sum(chosen))}
            </p>
            <div className="space-y-1.5">
              <p className="text-sm font-medium">Что это за продажи</p>
              <SegmentSwitch
                ariaLabel="Что это за продажи"
                value={part}
                options={[
                  { value: "bar", label: "Бар" },
                  { value: "hookah", label: "Кальяны" },
                ]}
                disabled={saving}
                onChange={setPart}
              />
              <p className="text-[13px] text-muted-foreground">
                Сумма уменьшит процент от {part === "bar" ? "бара" : "кальянов"} и процент от оборота
              </p>
            </div>
            <Field
              id="exclusion-reason"
              required
              label="Причина"
              hint="Причина попадёт в «Историю» смены"
              error={showErrors ? reasonError : null}
            >
              {(control) => (
                <Textarea
                  {...control}
                  aria-required
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={1000}
                  placeholder="Например, коктейли пробили, но не отдавали"
                />
              )}
            </Field>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </EditDrawer>
      {dialog}
    </>
  );
}
