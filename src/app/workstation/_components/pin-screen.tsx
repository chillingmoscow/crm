"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { CheckInGreeting, GREETING_MS } from "@/components/shared/workstation/check-in-greeting";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useWorkstationHeartbeat } from "@/components/shared/workstation/use-workstation-heartbeat";
import { celebrate } from "@/lib/celebrate";
import { cn } from "@/lib/utils";
import { writeArrival } from "@/lib/workstation/arrival";
import { clearOfflineData } from "@/lib/workstation/offline-store";
import { clearStationPages } from "@/lib/workstation/station-sw";
import { clearDeployDrafts } from "@/lib/deploy/client";
import { checkInTone, playCheckInTone, unlockCheckInSound } from "@/lib/workstation/check-in-sound";
import {
  checkInGreeting,
  phraseSet,
  pickCheckInPhrase,
  type CheckInGreeting as Greeting,
  type CheckInResult,
} from "@/lib/workstation/check-in-text";
import { pickGreeting, tidyPhrase } from "@/lib/workstation/greetings";
import { markNewsDue } from "@/lib/workstation/news-flag";
import { STATION_HOME } from "@/lib/workstation/station-paths";
import { endStaleSession, loginWithPin, type StationLogin, type StationPerson } from "../actions";
import { AVATAR_LIFT, AVATAR_SIZE, EntryGreeting, entryHello, type EntryPhase } from "./entry-greeting";
import { PIN_LENGTH, PinDots, PinKeypad } from "./pin-pad";
import { StationScreen, StationSubtitle, StationTitle } from "./station-top";
import { useRefState } from "./use-ref-state";
import styles from "./workstation.module.css";

const STALE_FAILED = "Не удалось завершить прежний вход. Обновите страницу";
const LAST_GREETING_KEY = "ws_last_greeting";

/** Пауза после четвёртой цифры до ответа на экране (как в макете). */
const SUBMIT_PAUSE_MS = 250;
/** Встряска и очистка точек после отказа. */
const SHAKE_MS = 450;
/** Шаги анимации входа от успешного ответа, мс (макет). */
const AT_MERGE = 560;
const AT_AVATAR = 900;
const AT_GREET = 1700;
/** Приветствие целиком: подъём + буквы ~1,2 с, полоска 3,2 с. */
const AT_LEAVE = AT_GREET + 1200 + 3300;
/** Без движения приветствие держится 1,5 с. */
const REDUCED_HOLD_MS = 1500;

type Phase = "input" | "gather" | EntryPhase;

function readLastGreeting(): string | null {
  try {
    return window.localStorage.getItem(LAST_GREETING_KEY);
  } catch {
    return null;
  }
}

function saveLastGreeting(phrase: string): void {
  try {
    window.localStorage.setItem(LAST_GREETING_KEY, phrase);
  } catch {
    // Без хранилища фраза может повториться — не страшно.
  }
}

/**
 * Вход в работу по ПИНу на подключённой станции: четыре точки, клавиатура
 * 3×4 и ввод с физической клавиатуры. После четвёртой цифры — `loginWithPin`;
 * отказ — точки краснеют, встряхиваются, текст с сервера. Успех — анимация
 * входа по макету: точки слетаются → одна вырастает в аватар → «Доброй
 * смены, <имя>!» по буквам, фраза, полоска → «Главная» (клик, Enter — сразу).
 */
export function PinScreen({
  top,
  stale: staleProp,
  signedIn,
}: {
  top: string;
  stale: boolean;
  /** Вход станции уже открыт (страницу перерисовал ответ на вход по ПИНу). */
  signedIn: boolean;
}) {
  const router = useRouter();
  useWorkstationHeartbeat();

  // Экран ПИНа без открытого входа: сохранённое для просмотра без интернета
  // (страницы и снимки прошлого входа) стереть — следующий войдёт с чистого листа.
  const signedInAtMount = useRef(signedIn);
  useEffect(() => {
    if (signedInAtMount.current) return;
    void clearOfflineData();
    void clearStationPages();
    clearDeployDrafts();
  }, []);

  const [pin, pinRef, setPin] = useRefState("");
  const [error, setError] = useState<string | null>(null);
  const [shake, setShake] = useState(false);
  const [busy, busyRef, setBusy] = useRefState(false);
  const [pressed, setPressed] = useState<string | null>(null);
  // Пока прежний вход не закрыт, вводить ПИН рано: иначе он гонялся бы с выходом.
  // Закрытие прежнего входа само перерисует страницу уже со `stale: false`;
  // ждём ответа на свой вызов, а не нового пропа — поэтому значение первого показа.
  const [stale] = useState(staleProp);
  const [ready, readyRef, setReady] = useRefState(!stale);

  const [phase, phaseRef, setPhase] = useRefState<Phase>("input");
  const [leaving, setLeaving] = useState(false);
  const [person, setPerson] = useState<StationPerson | null>(null);
  const [phrase, setPhrase] = useState("");
  // Доступа к станции нет, приход отмечен: приветствие вместо входа (станция остаётся на экране ПИНа).
  const [marked, setMarked] = useState<{ data: CheckInResult; greeting: Greeting } | null>(null);
  const [gather, setGather] = useState<{ x: number; y: number }[] | null>(null);

  const dotsRef = useRef<HTMLDivElement>(null);
  const timers = useRef<number[]>([]);
  const mounted = useRef(true);
  const pressTimer = useRef<number | null>(null);

  // Таймер не срабатывает после ухода с экрана: никаких переходов от размонтированного экрана.
  const later = useCallback((ms: number, fn: () => void) => {
    timers.current.push(
      window.setTimeout(() => {
        if (mounted.current) fn();
      }, ms),
    );
  }, []);
  const clearTimers = useCallback(() => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  }, []);
  // Звук браузер разрешает только после нажатия: будим его на вводе ПИНа (фанфары в день рождения).
  useEffect(() => unlockCheckInSound(), []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimers();
      if (pressTimer.current) window.clearTimeout(pressTimer.current);
    };
  }, [clearTimers]);

  useEffect(() => {
    if (!stale) return;
    let cancelled = false;
    void endStaleSession()
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          // Текст отказа уже говорит «попробуйте ещё раз» — здесь путь один: обновить страницу.
          setError(STALE_FAILED);
          return;
        }
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) setError(STALE_FAILED);
      });
    return () => {
      cancelled = true;
    };
  }, [stale, setReady]);

  // Вход открыт, а приветствия нет (страницу перерисовали вне нашего входа) —
  // здесь делать нечего, уходим на «Главную».
  useEffect(() => {
    if (signedIn && phaseRef.current === "input" && !busyRef.current) router.replace(STATION_HOME);
  }, [signedIn, phaseRef, busyRef, router]);

  /** Уход на «Главную» (по таймеру, клику, Enter). */
  const leave = useCallback(() => setLeaving(true), []);

  // Где сейчас аватар — для «прилёта в меню», затем переход.
  useEffect(() => {
    if (!leaving || !person) return;
    clearTimers();
    // Место аватара — номинальное (круг 112px, поднятый над центром экрана), а не
    // текущий кадр: при пропуске на «слиянии» или посреди подъёма аватар ещё
    // мал или в пути, а полёт в меню строится от этого прямоугольника.
    const screen = dotsRef.current?.closest("[data-station-screen]")?.getBoundingClientRect();
    if (screen) {
      writeArrival({
        x: screen.left + screen.width / 2 - AVATAR_SIZE / 2,
        y: screen.top + screen.height / 2 - AVATAR_SIZE / 2 - AVATAR_LIFT,
        size: AVATAR_SIZE,
        initials: person.initials,
        avatarUrl: person.avatarUrl,
        firstName: person.firstName,
        at: Date.now(),
      });
    }
    router.replace(STATION_HOME);
  }, [leaving, person, router, clearTimers]);

  /** Успешный вход: анимация по шагам макета. */
  const enter = useCallback(
    (who: StationPerson) => {
      const next = tidyPhrase(pickGreeting(who.gender, readLastGreeting()));
      saveLastGreeting(next);
      setPerson(who);
      setPhrase(next);
      router.prefetch(STATION_HOME);
      if (who.avatarUrl) new Image().src = who.avatarUrl;

      // День рождения: конфетти на весь экран (без них при reduced-motion — `celebrate`
      // проверяет сам) и фанфары, если в заведении включён звук отметки.
      const greet = () => {
        setPhase("greet");
        if (!who.birthday) return;
        void celebrate();
        if (who.sound) playCheckInTone("birthday");
      };

      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        greet();
        later(REDUCED_HOLD_MS, leave);
        return;
      }

      // 1. Точки слетаются в центр экрана.
      const root = dotsRef.current?.closest("[data-station-screen]")?.getBoundingClientRect();
      const dots = dotsRef.current ? Array.from(dotsRef.current.children) : [];
      if (root) {
        const cx = root.left + root.width / 2;
        const cy = root.top + root.height / 2;
        setGather(
          dots.map((d) => {
            const r = d.getBoundingClientRect();
            return { x: cx - (r.left + r.width / 2), y: cy - (r.top + r.height / 2) };
          }),
        );
      }
      setPhase("gather");
      // 2. Сливаются в одну, она вырастает. 3. Аватар и кольцо. 4. Подъём и приветствие.
      later(AT_MERGE, () => setPhase("merge"));
      later(AT_AVATAR, () => setPhase("avatar"));
      later(AT_GREET, greet);
      later(AT_LEAVE, leave);
    },
    [later, leave, router, setPhase],
  );

  const closeMarked = useCallback(() => {
    clearTimers();
    setMarked(null);
    setPin("");
    setBusy(false);
  }, [clearTimers, setPin, setBusy]);

  /** Приход отмечен без входа в станцию: приветствие на 4 с (или нажатие), затем снова ввод ПИНа. */
  const showMarked = useCallback(
    (data: CheckInResult & { sound: boolean }) => {
      const phrase = pickCheckInPhrase(data.gender, phraseSet(data), readLastGreeting());
      if (data.status === "marked") saveLastGreeting(phrase);
      setMarked({ data, greeting: checkInGreeting(data, phrase) });
      if (data.sound) playCheckInTone(checkInTone(data));
      later(GREETING_MS, closeMarked);
    },
    [later, closeMarked],
  );

  const submit = useCallback(
    async (value: string) => {
      setBusy(true);
      const started = Date.now();
      let outcome: { ok: true; login: StationLogin } | { ok: false; error: string };
      try {
        const result = await loginWithPin(value);
        outcome = result.ok ? { ok: true, login: result.data } : { ok: false, error: result.error };
      } catch {
        outcome = { ok: false, error: "Не удалось войти по ПИНу. Проверьте соединение" };
      }
      const final = outcome;
      later(Math.max(0, SUBMIT_PAUSE_MS - (Date.now() - started)), () => {
        if (final.ok) {
          if (final.login.kind === "login") {
            markNewsDue();
            enter(final.login.person);
          } else showMarked(final.login.result);
          return;
        }
        setError(final.error);
        setShake(true);
        later(SHAKE_MS, () => {
          setShake(false);
          setPin("");
          setBusy(false);
        });
      });
    },
    [enter, later, setBusy, setPin, showMarked],
  );

  const press = useCallback(
    (key: string) => {
      const phase = phaseRef.current;
      if (phase !== "input") {
        // Пропуск — когда уже ясно, кто вошёл (точки слетелись).
        if ((key === "Enter" || key === " ") && phase !== "gather") leave();
        return;
      }
      if (busyRef.current || !readyRef.current) return;
      if (/^\d$/.test(key) || key === "Backspace") {
        setPressed(key);
        if (pressTimer.current) window.clearTimeout(pressTimer.current);
        pressTimer.current = window.setTimeout(() => setPressed(null), 150);
      }
      if (/^\d$/.test(key)) {
        const pin = pinRef.current;
        if (pin.length >= PIN_LENGTH) return;
        const next = pin + key;
        setError(null);
        setPin(next);
        if (next.length === PIN_LENGTH) void submit(next);
      } else if (key === "Backspace") {
        setPin(pinRef.current.slice(0, -1));
      }
    },
    [phaseRef, busyRef, readyRef, pinRef, setPin, submit, leave],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // Enter и пробел нужны только приветствию (пропуск); при вводе ПИНа их не трогаем.
      const skipKey = e.key === "Enter" || e.key === " ";
      if (skipKey && phaseRef.current === "input") return;
      if (/^\d$/.test(e.key) || e.key === "Backspace" || skipKey) {
        e.preventDefault();
        press(e.key);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [press, phaseRef]);

  const entering = phase !== "input";
  const greeting = phase === "merge" || phase === "avatar" || phase === "greet";

  return (
    <StationScreen top={top}>
      {/* Для чтения с экрана: сколько цифр набрано, затем приветствие. */}
      <p aria-live="polite" className="sr-only">
        {phase === "input" && pin.length > 0 ? `Введено ${pin.length} из ${PIN_LENGTH}` : ""}
      </p>
      <p aria-live="polite" className="sr-only">
        {phase === "greet" && person
          ? `${entryHello(person)} ${phrase}`
          : ""}
      </p>
      <div className="flex flex-col items-center" aria-hidden={entering || undefined}>
        <div className={cn(entering && styles.away)}>
          <StationTitle className="text-[30px]">Войти в работу</StationTitle>
          <StationSubtitle className="mt-1.5">ПИН — тот же, что на кассе</StationSubtitle>
        </div>
        <PinDots
          ref={dotsRef}
          length={pin.length}
          error={shake}
          gather={entering ? gather : null}
          hidden={greeting}
        />
        <p
          role="alert"
          className={cn("mt-2.5 h-[18px] text-center text-[13px] text-destructive", entering && styles.away)}
        >
          {error}
        </p>
        <PinKeypad
          className={cn(entering && styles.away)}
          pressed={pressed}
          disabled={busy || !ready || entering}
          onKey={press}
        />
      </div>
      <Dialog open={marked !== null} onOpenChange={(open) => !open && closeMarked()}>
        <DialogContent>
          {marked && <CheckInGreeting result={marked.data} greeting={marked.greeting} onClose={closeMarked} />}
        </DialogContent>
      </Dialog>
      {person && greeting && (
        <EntryGreeting phase={phase} leaving={leaving} person={person} phrase={phrase} />
      )}
      {/* Клик в любом месте во время приветствия — сразу на «Главную». */}
      {greeting && (
        <button
          type="button"
          aria-label="Перейти к работе"
          className="absolute inset-0 z-10 cursor-pointer focus-visible:outline-none"
          onClick={leave}
        />
      )}
    </StationScreen>
  );
}
