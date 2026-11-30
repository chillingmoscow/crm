"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CircleCheck, UserCheck } from "lucide-react";

import { checkInWithPin } from "@/app/workstation/actions";
import { PIN_LENGTH, PinDots, PinKeypad } from "@/app/workstation/_components/pin-pad";
import { useRefState } from "@/app/workstation/_components/use-ref-state";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogIcon, DialogTitle } from "@/components/ui/dialog";
import { CHECK_IN_EVENT, checkInMessage } from "@/lib/workstation/check-in-text";

/** Результат на экране, затем окно закрывается само. */
const RESULT_MS = 3000;
/** Встряска и очистка точек после отказа. */
const SHAKE_MS = 450;

/**
 * «Отметить приход»: ПИН сотрудника (та же клавиатура, что на входе станции,
 * и ввод с физической клавиатуры) → «Отмечено, 19:52, Иван» на 3 секунды и
 * окно закрывается. Того, кто работает за станцией, отметка не меняет.
 *
 * Окно смонтировано всегда (закрытие доигрывает анимацию); `session` меняется
 * при каждом открытии и пересоздаёт содержимое — ввод с чистого листа.
 */
export function CheckInDialog({
  open,
  session,
  onOpenChange,
}: {
  open: boolean;
  session: number;
  onOpenChange: (open: boolean) => void;
}) {
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <CheckInContent key={session} open={open} close={close} />
    </Dialog>
  );
}

function CheckInContent({ open, close }: { open: boolean; close: () => void }) {
  // Обработчик клавиш читает ref: две клавиши в одном кадре не теряют цифру.
  const [pin, pinRef, setPin] = useRefState("");
  const [busy, busyRef, setBusy] = useRefState(false);
  const [error, setError] = useState<string | null>(null);
  const [shake, setShake] = useState(false);
  const [pressed, setPressed] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const timers = useRef<number[]>([]);
  const later = useCallback((ms: number, fn: () => void) => {
    timers.current.push(window.setTimeout(fn, ms));
  }, []);
  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);

  const submit = useCallback(
    async (value: string) => {
      setBusy(true);
      let outcome: { ok: true; text: string } | { ok: false; error: string };
      try {
        const res = await checkInWithPin(value);
        outcome = res.ok ? { ok: true, text: checkInMessage(res.data) } : { ok: false, error: res.error };
      } catch {
        outcome = { ok: false, error: "Не удалось отметить приход. Проверьте соединение" };
      }
      if (outcome.ok) {
        setResult(outcome.text);
        // «Смена сейчас» перечитывает себя сразу.
        window.dispatchEvent(new Event(CHECK_IN_EVENT));
        later(RESULT_MS, close);
        return;
      }
      setError(outcome.error);
      setShake(true);
      later(SHAKE_MS, () => {
        setShake(false);
        setPin("");
        setBusy(false);
      });
    },
    [close, later, setBusy, setPin],
  );

  const press = useCallback(
    (key: string) => {
      // После успеха busy остаётся true до закрытия окна.
      if (busyRef.current) return;
      const pin = pinRef.current;
      if (/^\d$/.test(key) || key === "Backspace") {
        setPressed(key);
        later(150, () => setPressed(null));
      }
      if (/^\d$/.test(key)) {
        if (pin.length >= PIN_LENGTH) return;
        const next = pin + key;
        setError(null);
        setPin(next);
        if (next.length === PIN_LENGTH) void submit(next);
      } else if (key === "Backspace") {
        setPin(pin.slice(0, -1));
      }
    },
    [busyRef, pinRef, setPin, later, submit],
  );

  useEffect(() => {
    // Закрытое окно (и доигрывающее закрытие) клавиш не ловит.
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^\d$/.test(e.key) || e.key === "Backspace") {
        e.preventDefault();
        press(e.key);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, press]);

  return (
    <DialogContent>
      <DialogHeader>
        <DialogIcon tone="default" icon={UserCheck} />
        <DialogTitle>Отметить приход</DialogTitle>
        <DialogDescription>Введите свой ПИН — тот же, что на кассе</DialogDescription>
      </DialogHeader>
      <p aria-live="polite" className="sr-only">
        {result ?? (pin.length > 0 ? `Введено ${pin.length} из ${PIN_LENGTH}` : "")}
      </p>
      {/* Результат встаёт на место клавиатуры в той же клетке сетки: высота окна не прыгает. */}
      <div className="grid justify-items-center [&>*]:col-start-1 [&>*]:row-start-1">
        <div className={result ? "invisible flex flex-col items-center" : "flex flex-col items-center"} aria-hidden={!!result || undefined}>
          <PinDots length={pin.length} error={shake} gather={null} hidden={false} />
          <p role="alert" className="mt-2.5 min-h-5 text-center text-sm text-destructive">
            {error}
          </p>
          <PinKeypad pressed={pressed} disabled={busy} onKey={press} />
        </div>
        {result && (
          <div className="flex flex-col items-center justify-center gap-3 text-center">
            <span aria-hidden className="inline-flex size-14 items-center justify-center rounded-full bg-emerald-500/10">
              <CircleCheck className="size-7 text-emerald-700 dark:text-emerald-400" />
            </span>
            <p className="text-base font-semibold">{result}</p>
          </div>
        )}
      </div>
    </DialogContent>
  );
}
