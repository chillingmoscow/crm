"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CircleAlert, CircleCheck, CircleMinus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import type { ShiftAttendanceMark, ShiftAttendanceState } from "@/lib/payroll/types";
import { addDays } from "@/lib/sales/time";
import type { ShiftReviewDecision } from "@/lib/payroll/shift-attendance";
import { reviewShiftAttendance } from "../actions";
import { unwrapAction } from "@/lib/actions/result";

const descriptions: Record<ShiftAttendanceState, string> = {
  missing: "Смену можно засчитать вручную.",
  scheduled: "Выход засчитан по графику.",
  included: "Выход засчитан по решению управляющего.",
  excluded: "Выход исключён из расчёта по решению управляющего.",
};

/**
 * Заголовок и значок отметки выхода — общие для значка в углу смены и
 * карточки при наведении на смену.
 */
export function attendanceView(mark: ShiftAttendanceMark) {
  const heading = mark.state === "excluded"
    ? "Смена не засчитана"
    : mark.state === "included"
      ? "Выход засчитан"
      : mark.hasQuickResto
      ? mark.state === "missing" ? "Отметка не связана со сменой" : "Выход проверен"
      : mark.markSource === "workstation" ? "Нет отметки на рабочей станции" : "Нет отметки в Quick Resto";
  // Значок по состоянию: внимание — янтарный, решённое — нейтральная
  // галочка, исключённая из расчёта смена — приглушённый минус.
  const attention = mark.sourceState === "error" || mark.crossBoundary || mark.state === "missing";
  const Icon = attention ? CircleAlert : mark.state === "excluded" ? CircleMinus : CircleCheck;
  return { heading, Icon, attention };
}

export function ShiftAttendancePopover({ shiftId, version, mark, canReview, onReviewed }: {
  shiftId: string;
  version: number;
  mark: ShiftAttendanceMark;
  canReview: boolean;
  /** Решение сохранено: сетка сразу меняет значок и пересчитывает уведомление. */
  onReviewed?: (decision: ShiftReviewDecision, reason: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const pinned = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearClose = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
  };
  useEffect(() => () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
  }, []);
  const closeOnLeave = () => {
    if (!pinned.current) closeTimer.current = setTimeout(() => setOpen(false), 180);
  };
  const pending = mark.sourceState === "pending" || mark.sourceState === "loading" ||
    (mark.sourceState === "complete" && savedAt !== null && savedAt === mark.syncedAt);
  const failed = mark.sourceState === "error";
  const { heading, Icon, attention } = attendanceView(mark);
  const tone = attention
    ? "text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
    : "text-muted-foreground hover:bg-accent";
  const save = async (decision: "include" | "exclude") => {
    if (saving || pending || mark.sourceState !== "complete" || !mark.syncedAt) return;
    setSaving(true);
    try {
      const text = reason.trim() || "Выход подтверждён по расписанию";
      unwrapAction(await reviewShiftAttendance({
        shiftId,
        version,
        syncedAt: mark.syncedAt,
        decision,
        reason: text,
      }));
      setSavedAt(mark.syncedAt);
      onReviewed?.(decision, text);
      toast.success("Решение сохранено. Начисления пересчитываются.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Не удалось сохранить решение");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Popover open={open} onOpenChange={(next) => {
      if (!next) {
        pinned.current = false;
        setReason("");
        clearClose();
      }
      setOpen(next);
    }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={heading}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={`touch-target absolute right-0.5 top-0.5 grid size-6 place-items-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${tone}`}
          onPointerEnter={(event) => {
            if (event.pointerType !== "mouse") return;
            clearClose();
            setOpen(true);
          }}
          onPointerLeave={closeOnLeave}
          onClick={(event) => {
            clearClose();
            if (open && !pinned.current) {
              pinned.current = true;
              event.preventDefault();
            } else {
              pinned.current = !open;
            }
          }}
        >
          <Icon aria-hidden="true" className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        aria-label={heading}
        align="end"
        className="w-80 max-w-[calc(100vw-24px)] space-y-3 p-3"
        onPointerEnter={clearClose}
        onPointerLeave={closeOnLeave}
        onOpenAutoFocus={(event) => {
          if (!pinned.current) event.preventDefault();
        }}
      >
        <div className="space-y-1">
          <p className="text-sm font-semibold">{heading}</p>
          <p className="text-xs text-muted-foreground">
            {failed ? "Пересчёт не завершился. Проверьте синхронизацию зарплаты."
              : pending ? "Начисления пересчитываются."
                : mark.crossBoundary ? "Сначала проверьте отметку на границе рабочего дня." : descriptions[mark.state]}
          </p>
          {mark.reason && !pending && <p className="text-xs text-muted-foreground">{mark.reason}</p>}
          {mark.crossBoundary && !pending && (
            <Link className="text-xs text-brand hover:underline" href={`/schedule/attendance?date=${addDays(mark.date, -1)}`}>
              Сверить предыдущий рабочий день
            </Link>
          )}
        </div>
        {canReview && mark.syncedAt && mark.sourceState === "complete" && !pending && (
          <>
            <div className="space-y-1.5">
              <Label htmlFor={`shift-review-reason-${shiftId}`} className="text-xs">Причина решения</Label>
              <Input
                id={`shift-review-reason-${shiftId}`}
                value={reason}
                onFocus={() => { pinned.current = true; }}
                onChange={(event) => setReason(event.target.value)}
                placeholder="Обязательна для исключения"
                maxLength={1000}
                className="h-8 text-base md:text-sm"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={saving || mark.state === "included" || mark.crossBoundary} onClick={() => void save("include")}>Подтвердить выход</Button>
              <Button size="sm" variant="outline" disabled={saving || mark.state === "excluded" || reason.trim().length < 3} onClick={() => void save("exclude")}>Не учитывать</Button>
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
