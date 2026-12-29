"use client";

import { useRef, useState, type ReactNode } from "react";
import { CheckCheck } from "lucide-react";
import { toast } from "sonner";

import { postStockActAction as postStockActActionRaw } from "@/app/(dashboard)/documents/writeoffs/acts-actions";
import { ConfirmDialog, type DialogConsequence } from "@/components/shared/confirm-dialog";
import { actionErrorMessage, unwrapAction } from "@/lib/actions/result";
import { deploySafe } from "@/lib/deploy/client";
import { formatDayMonthTime } from "@/lib/format/date";
import { docNumber } from "@/lib/format/number";
import { countRu } from "@/lib/format/plural";
import type { StockActCard } from "@/lib/stock/acts/card";
import { canPostNow } from "@/lib/stock/acts/pending";

const postStockAct = deploySafe(postStockActActionRaw);
const actsText = (n: number) => countRu(n, "акт", "акта", "актов");

type Failure = { id: string; title: string; error: string };
type Run = {
  ids: string[];
  /** Сколько актов в проходе: список перечитывается, пока окно открыто, а число в нём не прыгает. */
  count: number;
  /** Номер акта, который проводится сейчас; null — ещё не начали или уже закончили. */
  current: number | null;
  posted: number;
  failures: Failure[] | null;
};

/**
 * Групповое проведение. Акты идут по одному: Quick Resto меняет остатки, и следующий акт считается
 * уже от новых. Не прошедший акт остальных не останавливает; окно остаётся с причинами, и повтор
 * берёт только непроведённые. `acts` — свежий список экрана: после сбоя ревизия и статус меняются.
 */
export function useBulkPost({
  acts,
  timezone,
  onChanged,
  onFinished,
}: {
  acts: readonly StockActCard[];
  timezone: string;
  onChanged: () => Promise<unknown> | void;
  /** Проход закончен: выделение в списке пора снять. */
  onFinished: () => void;
}): { start: (ids: string[]) => void; dialog: ReactNode } {
  const [open, setOpen] = useState(false);
  const [run, setRun] = useState<Run>({ ids: [], count: 0, current: null, posted: 0, failures: null });
  const running = useRef(false);

  const ready = acts.filter((a) => run.ids.includes(a.id) && canPostNow(a));
  const busy = run.current !== null;
  const isWriteoff = acts.some((a) => a.kind === "writeoff");

  const titleOf = (card: StockActCard) =>
    [
      card.qrNumbers.length > 0 ? card.qrNumbers.map(docNumber).join(", ") : formatDayMonthTime(card.occurredAt, new Date(), timezone),
      card.author.name,
    ].join(", ");

  async function confirm() {
    if (running.current) return;
    running.current = true;
    // Сначала старые: остатки меняются в том же порядке, в каком всё происходило.
    const queue = [...ready].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
    const failures: Failure[] = [];
    const short = new Set<string>();
    const notices = new Set<string>();
    for (const [i, card] of queue.entries()) {
      setRun((r) => ({ ...r, count: queue.length, current: i + 1 }));
      try {
        const r = unwrapAction(await postStockAct(card.id, card.revision, null));
        for (const s of r.shortages) short.add(s.name);
        if (r.notice) notices.add(r.notice);
      } catch (e) {
        failures.push({
          id: card.id,
          title: titleOf(card),
          error: actionErrorMessage(e, "Нет ответа от сервера. Обновите список и проверьте"),
        });
      }
    }
    try {
      await onChanged();
    } catch {
      // Список перечитается сам или по «Повторить»: итог проведения уже известен.
    }
    const posted = queue.length - failures.length;
    onFinished();
    running.current = false;
    if (failures.length > 0)
      setRun({ ids: failures.map((f) => f.id), count: failures.length, current: null, posted, failures });
    else {
      setRun((r) => ({ ...r, current: null }));
      setOpen(false);
    }
    if (posted > 0) {
      const title = `Проведено: ${actsText(posted)}`;
      if (short.size > 0) toast.warning(title, { description: `На складе не хватало: ${[...short].join(", ")}` });
      else toast.success(title);
    }
    for (const notice of notices) toast.message(notice);
  }

  const consequences: DialogConsequence[] = [
    { text: "Остатки в Quick Resto изменятся. Чего не хватает, уйдёт в минус", kind: "info" },
    ...(isWriteoff
      ? [{ text: "Кто платит — по причине акта. Уже выбранный плательщик не изменится", kind: "keep" as const }]
      : []),
  ];
  const failures = run.failures;
  const dialog = (
    <ConfirmDialog
      open={open}
      onOpenChange={setOpen}
      icon={failures ? undefined : CheckCheck}
      tone={failures ? "warning" : "default"}
      title={
        failures
          ? `Не удалось провести ${actsText(failures.length)}`
          : `Провести ${actsText(run.count)}?`
      }
      description={
        failures
          ? run.posted > 0
            ? `Остальные проведены: ${run.posted}`
            : undefined
          : "Акты проведутся по очереди. Не закрывайте страницу, пока не закончим"
      }
      consequences={failures ? undefined : consequences}
      confirmLabel={failures ? "Провести ещё раз" : `Провести ${actsText(run.count)}`}
      pendingLabel={`Проводим ${run.current ?? 1} из ${run.count}…`}
      cancelLabel={failures ? "Закрыть" : undefined}
      busy={busy}
      confirmDisabled={ready.length === 0}
      onConfirm={() => void confirm()}
    >
      {failures && (
        <ul className="max-h-64 space-y-3 overflow-y-auto text-sm">
          {failures.map((f) => (
            <li key={f.id} className="min-w-0 break-words">
              <p className="font-medium">{f.title}</p>
              <p className="text-muted-foreground">{f.error}</p>
            </li>
          ))}
        </ul>
      )}
    </ConfirmDialog>
  );

  return {
    start: (ids) => {
      setRun({ ids, count: ids.length, current: null, posted: 0, failures: null });
      setOpen(true);
    },
    dialog,
  };
}
