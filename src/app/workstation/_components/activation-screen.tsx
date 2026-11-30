"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { normalizeActivationCode } from "@/lib/workstation/activation-code";
import { dropStationKey } from "../actions";
import { ActivatedScreen } from "./activated-screen";
import { CODE_LENGTH, DigitCells } from "./digit-cells";
import { StationScreen, StationSubtitle, StationTitle } from "./station-top";
import { useRefState } from "./use-ref-state";

/** Пауза после шестой цифры до экрана «готово» (как в макете). */
const SUBMIT_PAUSE_MS = 450;
/** Сколько держится экран «готово» до ПИНа. */
const READY_HOLD_MS = 3200;
/** Встряска и очистка клеток после отказа. */
const SHAKE_MS = 450;
const FAILED = "Не удалось подключить станцию";

/**
 * Подключение компьютера кодом из карточки заведения. Шесть клеток; ввод с
 * клавиатуры (цифры, Backspace) и вставкой; после шестой цифры — запрос на
 * `/api/workstation/activate`. Верно — «Станция „…“ готова», через ~3 с
 * страница перечитывается и показывает ПИН. Неверно — клетки встряхиваются,
 * текст ошибки, клетки очищаются.
 *
 * `disabled` — у браузера был ключ станции, но её отключили, заблокировали
 * или ключ не узнан: тот же экран с объяснением. Такой ключ браузер забывает
 * сам (`dropKey`).
 */
export function ActivationScreen({
  disabled: disabledProp,
  dropKey: dropKeyProp,
}: {
  disabled: boolean;
  dropKey: boolean;
}) {
  const router = useRouter();
  // Забытый ключ перерисует страницу уже без ключа (server action меняет
  // cookie): объяснение и ожидание держим по первому показу, а не по новому пропу.
  const [disabled] = useState(disabledProp);
  const [dropKey] = useState(dropKeyProp);
  const inputRef = useRef<HTMLInputElement>(null);
  const [code, codeRef, setCode] = useRefState("");
  const [busy, busyRef, setBusy] = useRefState(false);
  const [shake, setShake] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ready, readyRef, setReady] = useRefState<{ name: string; venueName: string } | null>(null);
  // Пока ключ отключённой станции не забыт, новый код не отправляем: иначе
  // запоздавшее удаление cookie стёрло бы только что выданный ключ.
  const [keyDropped, keyDroppedRef, setKeyDropped] = useRefState(!dropKey);
  const timers = useRef<number[]>([]);

  const mounted = useRef(true);
  // Таймер не срабатывает после ухода с экрана: никакого refresh от размонтированного экрана.
  const later = useCallback((ms: number, fn: () => void) => {
    timers.current.push(
      window.setTimeout(() => {
        if (mounted.current) fn();
      }, ms),
    );
  }, []);
  useEffect(() => {
    mounted.current = true;
    const list = timers.current;
    return () => {
      mounted.current = false;
      list.forEach((t) => window.clearTimeout(t));
    };
  }, []);

  useEffect(() => {
    if (!dropKey) return;
    let cancelled = false;
    void dropStationKey()
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setKeyDropped(true);
      });
    return () => {
      cancelled = true;
    };
  }, [dropKey, setKeyDropped]);

  const submit = useCallback(
    async (value: string) => {
      setBusy(true);
      const started = Date.now();
      let failure: string | null = null;
      let result: { name: string; venueName: string } | null = null;
      try {
        const res = await fetch("/api/workstation/activate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: value }),
        });
        const body = (await res.json().catch(() => ({}))) as {
          error?: unknown;
          name?: unknown;
          venueName?: unknown;
        };
        if (res.ok) {
          result = {
            name: typeof body.name === "string" ? body.name : "",
            venueName: typeof body.venueName === "string" ? body.venueName : "",
          };
        } else {
          failure = typeof body.error === "string" && body.error ? body.error : FAILED;
        }
      } catch {
        failure = `${FAILED}. Проверьте соединение`;
      }

      const wait = Math.max(0, SUBMIT_PAUSE_MS - (Date.now() - started));
      later(wait, () => {
        if (result) {
          setReady(result);
          // Страница перечитает ключ и покажет ПИН.
          later(READY_HOLD_MS, () => router.refresh());
          return;
        }
        setError(failure);
        setShake(true);
        later(SHAKE_MS, () => {
          setShake(false);
          setCode("");
          setBusy(false);
          inputRef.current?.focus();
        });
      });
    },
    [later, router, setBusy, setReady, setCode],
  );

  const change = useCallback(
    (next: string) => {
      if (busyRef.current || readyRef.current) return;
      const digits = next.replace(/\D/g, "").slice(0, CODE_LENGTH);
      if (digits.length > codeRef.current.length) setError(null);
      setCode(digits);
      if (digits.length === CODE_LENGTH && keyDroppedRef.current) void submit(digits);
    },
    [busyRef, readyRef, codeRef, keyDroppedRef, setCode, submit],
  );

  // Ключ отключённой станции забыт позже, чем дописан код: отправляем сейчас.
  useEffect(() => {
    if (keyDropped && code.length === CODE_LENGTH && !busy && !ready) void submit(code);
    // Только по готовности ключа: остальные изменения идут через change().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyDropped]);

  const paste = useCallback(
    (text: string) => {
      const exact = normalizeActivationCode(text);
      change(exact ?? codeRef.current + text);
    },
    [change, codeRef],
  );

  // Ввод с клавиатуры, даже если поле кода потеряло фокус (кликнули мимо).
  useEffect(() => {
    if (ready) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target === inputRef.current || e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^\d$/.test(e.key)) {
        e.preventDefault();
        change(codeRef.current + e.key);
        inputRef.current?.focus();
      } else if (e.key === "Backspace") {
        e.preventDefault();
        change(codeRef.current.slice(0, -1));
        inputRef.current?.focus();
      }
    };
    const onPaste = (e: ClipboardEvent) => {
      if (e.target === inputRef.current) return;
      const text = e.clipboardData?.getData("text");
      if (!text) return;
      e.preventDefault();
      paste(text);
      inputRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("paste", onPaste);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("paste", onPaste);
    };
  }, [ready, change, paste, codeRef]);

  if (ready) return <ActivatedScreen name={ready.name} venueName={ready.venueName} />;

  return (
    <StationScreen top="Sheerly · Рабочая станция">
      <StationTitle>{disabled ? "Станция отключена" : "Подключить компьютер"}</StationTitle>
      <StationSubtitle>
        {disabled
          ? "Попросите управляющего выдать новый код в карточке заведения"
          : "Введите код, который выдал управляющий в карточке заведения"}
      </StationSubtitle>
      <DigitCells ref={inputRef} value={code} shake={shake} disabled={busy} onInput={change} onPaste={paste} />
      <p
        role="alert"
        className={cn("mt-2.5 h-[18px] text-center text-[13px] text-destructive", !error && "invisible")}
      >
        {error}
      </p>
    </StationScreen>
  );
}
