"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { UserCheck } from "lucide-react";

import { checkInWithPin } from "@/app/workstation/actions";
import { PIN_LENGTH, PinDots, PinKeypad } from "@/app/workstation/_components/pin-pad";
import { useRefState } from "@/app/workstation/_components/use-ref-state";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogIcon, DialogTitle } from "@/components/ui/dialog";
import {
  CHECK_IN_EVENT,
  checkInGreeting,
  phraseSet,
  pickCheckInPhrase,
  type CheckInGreeting as Greeting,
  type CheckInResult,
} from "@/lib/workstation/check-in-text";
import { checkInTone, playCheckInTone } from "@/lib/workstation/check-in-sound";

import { CheckInGreeting, GREETING_MS } from "./check-in-greeting";

/** Последняя показанная фраза: подряд одна и та же не выпадает. */
let lastPhrase: string | null = null;
/** Встряска и очистка точек после отказа. */
const SHAKE_MS = 450;

/**
 * «Отметить приход»: ПИН сотрудника (та же клавиатура, что на входе станции,
 * и ввод с физической клавиатуры) → окно становится приветствием
 * (`CheckInGreeting`) на 4 секунды и закрывается само; нажатие — сразу.
 * Того, кто работает за станцией, отметка не меняет.
 *
 * Окно смонтировано всегда (закрытие доигрывает анимацию); `session` меняется
 * при каждом открытии и пересоздаёт содержимое — ввод с чистого листа.
 * `firstDigit` — окно открыто цифрой с клавиатуры (ПИН без нажатий): она уже стоит
 * первой точкой.
 */
export function CheckInDialog({
  open,
  session,
  firstDigit,
  onOpenChange,
}: {
  open: boolean;
  session: number;
  firstDigit: string;
  onOpenChange: (open: boolean) => void;
}) {
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <CheckInContent key={session} open={open} close={close} firstDigit={firstDigit} />
    </Dialog>
  );
}

function CheckInContent({ open, close, firstDigit }: { open: boolean; close: () => void; firstDigit: string }) {
  // Обработчик клавиш читает ref: две клавиши в одном кадре не теряют цифру.
  const [pin, pinRef, setPin] = useRefState(/^\d$/.test(firstDigit) ? firstDigit : "");
  const [busy, busyRef, setBusy] = useRefState(false);
  const [error, setError] = useState<string | null>(null);
  const [shake, setShake] = useState(false);
  const [pressed, setPressed] = useState<string | null>(null);
  const [result, setResult] = useState<{ data: CheckInResult; greeting: Greeting } | null>(null);

  const timers = useRef<number[]>([]);
  const later = useCallback((ms: number, fn: () => void) => {
    timers.current.push(window.setTimeout(fn, ms));
  }, []);
  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);
  // Автозакрытие приветствия: снимается, когда окно закрыли раньше (нажатием, Esc, крестиком).
  const autoClose = useRef<number | null>(null);
  const stopAutoClose = useCallback(() => {
    if (autoClose.current !== null) window.clearTimeout(autoClose.current);
    autoClose.current = null;
  }, []);
  useEffect(() => {
    if (!open) stopAutoClose();
  }, [open, stopAutoClose]);
  useEffect(() => stopAutoClose, [stopAutoClose]);
  const closeNow = useCallback(() => {
    stopAutoClose();
    close();
  }, [close, stopAutoClose]);

  const submit = useCallback(
    async (value: string) => {
      setBusy(true);
      let outcome: { ok: true; data: CheckInResult & { sound: boolean } } | { ok: false; error: string };
      try {
        const res = await checkInWithPin(value);
        outcome = res.ok ? { ok: true, data: res.data } : { ok: false, error: res.error };
      } catch {
        outcome = { ok: false, error: "Не удалось отметить приход. Проверьте соединение" };
      }
      if (outcome.ok) {
        const data = outcome.data;
        const phrase = pickCheckInPhrase(data.gender, phraseSet(data), lastPhrase);
        if (data.status === "marked") lastPhrase = phrase;
        setResult({ data, greeting: checkInGreeting(data, phrase) });
        // Звук — вместе с приветствием, если он включён в заведении.
        if (data.sound) playCheckInTone(checkInTone(data));
        // «Смена сейчас» перечитывает себя сразу.
        window.dispatchEvent(new Event(CHECK_IN_EVENT));
        stopAutoClose();
        autoClose.current = window.setTimeout(() => {
          autoClose.current = null;
          close();
        }, GREETING_MS);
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
    [close, later, setBusy, setPin, stopAutoClose],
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
      <p aria-live="polite" className="sr-only">
        {result
          ? `${result.greeting.hello} ${result.greeting.line}. ${result.greeting.arrival.text}`
          : pin.length > 0
            ? `Введено ${pin.length} из ${PIN_LENGTH}`
            : ""}
      </p>
      {/* Приветствие встаёт на место заголовка и клавиатуры в той же клетке сетки: высота окна не прыгает. */}
      <div className="grid [&>*]:col-start-1 [&>*]:row-start-1">
        <div className={result ? "invisible" : undefined} aria-hidden={!!result || undefined}>
          {/* Пока на экране приветствие, заголовок окна — его «Привет, …!»; здесь остаётся
              только место той же высоты. */}
          <DialogHeader>
            <DialogIcon tone="default" icon={UserCheck} />
            {result ? (
              <>
                <p className="text-[18px] font-semibold leading-tight tracking-tight">Отметить приход</p>
                <p className="text-sm leading-normal">Введите свой ПИН — тот же, что на кассе</p>
              </>
            ) : (
              <>
                <DialogTitle>Отметить приход</DialogTitle>
                <DialogDescription>Введите свой ПИН — тот же, что на кассе</DialogDescription>
              </>
            )}
          </DialogHeader>
          <div className="mt-4 flex flex-col items-center">
            <PinDots length={pin.length} error={shake} gather={null} hidden={false} />
            <p role="alert" className="mt-2.5 min-h-5 text-center text-sm text-destructive">
              {error}
            </p>
            <PinKeypad pressed={pressed} disabled={busy} onKey={press} />
          </div>
        </div>
        {result && <CheckInGreeting result={result.data} greeting={result.greeting} onClose={closeNow} />}
      </div>
    </DialogContent>
  );
}
