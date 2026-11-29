"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, Clock } from "lucide-react";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { LATE_GRACE_MIN } from "@/lib/hall/status";
import { formatClock } from "@/lib/hall/time";
import { cn } from "@/lib/utils";
import { firstName } from "./table-card";
import type { LateAsk } from "./use-reservation-actions";

type Choice = "late" | "on_time";

/**
 * «Пришли» при опоздании больше 15 минут: опоздали гости или «Пришли» нажали
 * позже. Один вопрос, два ответа (общий `ConfirmDialog`, жёлтый тон: решение
 * попадает в историю гостя). Ответ не выбран заранее — хостес отвечает сама;
 * стрелки ходят по ответам, ⌘↵ — «Отметить приход». Приход в обоих случаях —
 * «сейчас»; записанное опоздание считает база.
 */
export function LateArrivalDialog({ ask }: { ask: LateAsk | null }) {
  // Окно доигрывает закрытие с прежним текстом.
  const last = useRef<LateAsk | null>(ask);
  if (ask) last.current = ask;
  const shown = ask ?? last.current;
  const [choice, setChoice] = useState<Choice | null>(null);
  const key = ask ? `${ask.r.id}:${ask.r.revision}` : null;
  useEffect(() => {
    if (key) setChoice(null);
  }, [key]);
  if (!shown) return null;

  const options: { value: Choice; label: string; hint: string }[] = [
    { value: "late", label: `Опоздали на ${shown.lateMin} мин`, hint: "Опоздание попадёт в историю гостя" },
    { value: "on_time", label: "Пришли вовремя, отмечаю позже", hint: "Опоздание не записывается" },
  ];
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
    e.preventDefault();
    const forward = e.key === "ArrowDown" || e.key === "ArrowRight";
    const i = options.findIndex((o) => o.value === choice);
    const at = i < 0 ? (forward ? 0 : options.length - 1) : (i + (forward ? 1 : options.length - 1)) % options.length;
    const next = options[at];
    setChoice(next.value);
    e.currentTarget.querySelector<HTMLElement>(`[data-value="${next.value}"]`)?.focus();
  };

  return (
    <ConfirmDialog
      open={ask !== null}
      onOpenChange={(o) => { if (!o) ask?.cancel(); }}
      tone="warning"
      icon={Clock}
      title={`Гости опоздали на ${shown.lateMin} мин?`}
      description={`${firstName(shown.r.guest)}, резерв на ${formatClock(shown.r.startMin)}. До ${LATE_GRACE_MIN} минут опоздание не считается.`}
      confirmLabel="Отметить приход"
      confirmDisabled={choice === null}
      busy={shown.busy}
      onConfirm={() => choice && ask?.choose(choice === "late")}
    >
      <div role="radiogroup" aria-label="Когда пришли гости" className="flex flex-col gap-2" onKeyDown={onKey}>
        {options.map((o, i) => {
          const selected = choice === o.value;
          return (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={selected}
              data-value={o.value}
              // Табом — в выбранный ответ (или в первый, пока не выбрали).
              tabIndex={selected || (choice === null && i === 0) ? 0 : -1}
              disabled={shown.busy}
              onClick={() => setChoice(o.value)}
              className={cn(
                "flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-left text-sm outline-none transition-colors",
                "hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                // Выбранная плитка — как плитки выбора DS: рамка brand и `bg-brand/10`.
                selected && "border-brand bg-brand/10 hover:bg-brand/10",
              )}
            >
              <span className="min-w-0">
                <span className="block font-medium">{o.label}</span>
                <span className="block text-[13px] text-muted-foreground">{o.hint}</span>
              </span>
              <Check aria-hidden className={cn("size-3.5 shrink-0 text-brand", !selected && "invisible")} />
            </button>
          );
        })}
      </div>
    </ConfirmDialog>
  );
}
