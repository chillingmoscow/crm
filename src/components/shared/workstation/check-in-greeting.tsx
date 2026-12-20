"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";

import { DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { celebrate } from "@/lib/celebrate";
import { StatusBadge } from "@/components/ui/status-badge";
import { cn } from "@/lib/utils";
import type { CheckInGreeting as Greeting, CheckInResult } from "@/lib/workstation/check-in-text";

import s from "./check-in-greeting.module.css";

/** Через сколько окно приветствия закрывается само. */
export const GREETING_MS = 4000;

/** 16 точек конфетти: по кругу, через одну дальше (84 / 102 / 120 px), цвета по очереди. */
const BURST = Array.from({ length: 16 }, (_, i) => {
  const angle = (i / 16) * Math.PI * 2;
  const r = 84 + (i % 3) * 18;
  const tone = i % 3 === 0 ? "bg-amber-500" : i % 3 === 2 ? "bg-emerald-500" : "bg-brand";
  return { x: Math.round(Math.cos(angle) * r), y: Math.round(Math.sin(angle) * r), tone };
});

/**
 * Приветствие после «Отметить приход», как на входе в станцию: крупное фото
 * (или инициалы), кольцо прорисовывается и «закрывается» галочкой, «Привет,
 * <имя>!», фраза и две плашки — время прихода (вовремя / опоздание) и смена.
 * Вовремя — зелёная вспышка и конфетти; с опозданием — янтарная, без конфетти;
 * отметка без смены — нейтрально, без вспышки и конфетти. В день рождения —
 * «С днём рождения, <имя>!» и конфетти на весь экран (фанфары играет окно отметки).
 * Полоска внизу — сколько осталось до автозакрытия; нажатие (и Enter / пробел —
 * фокус встаёт на приветствие) закрывает сразу. Приветствие — заголовок и описание
 * окна (`DialogTitle` / `DialogDescription`): их читает экранный диктор.
 */
export function CheckInGreeting({
  result,
  greeting,
  onClose,
}: {
  result: CheckInResult;
  greeting: Greeting;
  onClose: () => void;
}) {
  const [photoFailed, setPhotoFailed] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => button.current?.focus({ preventScroll: true }), []);
  // День рождения: конфетти на весь экран поверх окна (при reduced-motion `celebrate` молчит).
  const party = greeting.birthday && greeting.celebrate;
  useEffect(() => {
    if (party) void celebrate();
  }, [party]);
  const { tone } = greeting;
  const ring = tone === "success" ? "stroke-emerald-500" : tone === "warning" ? "stroke-amber-500" : "stroke-muted-foreground";
  const fill = tone === "success" ? "bg-emerald-500" : tone === "warning" ? "bg-amber-500" : "bg-muted-foreground";
  return (
    <div className="relative flex w-full flex-col items-center justify-center overflow-hidden rounded-lg py-2 text-center">
      {/* Вся карточка — кнопка «закрыть»; текст приветствия — заголовок окна, не её подпись. */}
      <button
        ref={button}
        type="button"
        onClick={onClose}
        aria-label="Закрыть"
        className="absolute inset-0 z-10 cursor-default rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <span aria-hidden className="relative grid size-[136px] place-items-center">
        {tone !== "neutral" ? (
          <span
            className={cn(
              s.glow,
              "absolute -inset-16 rounded-full blur-3xl",
              tone === "warning" ? "bg-amber-500/20" : "bg-emerald-500/20",
            )}
          />
        ) : null}
        {greeting.celebrate
          ? BURST.map((b, i) => (
              <i
                key={i}
                className={cn(s.burst, b.tone)}
                style={{ "--x": `${b.x}px`, "--y": `${b.y}px` } as CSSProperties}
              />
            ))
          : null}
        <svg viewBox="0 0 136 136" className="absolute inset-0 size-[136px]">
          <circle
            className={cn(s.ring, ring)}
            cx="68"
            cy="68"
            r="65"
            fill="none"
            strokeWidth="3"
            strokeLinecap="round"
            transform="rotate(-90 68 68)"
          />
        </svg>
        <span
          className={cn(
            s.avatarIn,
            "grid size-28 place-items-center overflow-hidden rounded-full bg-muted text-[38px] font-[650] text-foreground",
          )}
        >
          {result.avatarUrl && !photoFailed ? (
            // eslint-disable-next-line @next/next/no-img-element -- адрес уже через оптимизатор (avatarImageUrl)
            <img src={result.avatarUrl} alt="" className="size-full object-cover" onError={() => setPhotoFailed(true)} />
          ) : (
            result.initials
          )}
        </span>
        <span
          className={cn(
            s.badge,
            "absolute bottom-1 right-1 grid size-9 place-items-center rounded-full ring-4 ring-background",
            fill,
          )}
        >
          <svg viewBox="0 0 24 24" className="size-5">
            <path
              className={s.tick}
              d="M6 12.5 L10.5 17 L18 8"
              fill="none"
              stroke="white"
              strokeWidth="2.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      </span>

      <DialogTitle
        className={cn(s.up, "mt-6 text-[28px] font-bold leading-tight tracking-[-0.6px]")}
        style={{ animationDelay: "0.35s" }}
      >
        {greeting.hello}
      </DialogTitle>
      <DialogDescription
        className={cn(s.up, "mt-2 max-w-[360px] text-balance text-base text-muted-foreground")}
        style={{ animationDelay: "0.5s" }}
      >
        {greeting.line}
      </DialogDescription>
      <span className={cn(s.up, "mt-5 flex flex-wrap justify-center gap-2")} style={{ animationDelay: "0.65s" }}>
        <StatusBadge tone={greeting.arrival.tone}>{greeting.arrival.text}</StatusBadge>
        <StatusBadge tone={greeting.shift.tone}>{greeting.shift.text}</StatusBadge>
      </span>
      <span aria-hidden className="mt-6 block h-[3px] w-40 overflow-hidden rounded-sm bg-border">
        <span
          className={cn(s.bar, "block h-full w-full", fill)}
          style={{ "--ci-close": `${GREETING_MS}ms` } as CSSProperties}
        />
      </span>
    </div>
  );
}
