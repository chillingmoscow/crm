"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import type { StationPerson } from "../actions";
import styles from "./workstation.module.css";

export type EntryPhase = "merge" | "avatar" | "greet";

/** Круг аватара, px, и на сколько он поднимается над центром перед приветствием. */
export const AVATAR_SIZE = 112;
export const AVATAR_LIFT = 70;

/**
 * Заголовок приветствия входа: «Доброй смены, <имя>!», в день рождения (признак из
 * базы, 487) — «С днём рождения, <имя>!».
 */
export function entryHello(person: Pick<StationPerson, "firstName" | "birthday">): string {
  if (person.birthday) return person.firstName ? `С днём рождения, ${person.firstName}!` : "С днём рождения!";
  return person.firstName ? `Доброй смены, ${person.firstName}!` : "Доброй смены!";
}

/** Шаг букв в «Доброй смены, <имя>!». */
const LETTER_STEP_S = 0.028;

/**
 * Вторая половина анимации входа (первую — слёт точек — рисует `PinScreen`):
 * слившаяся точка вырастает в аватар (фото или инициалы), вокруг
 * прорисовывается кольцо; аватар поднимается, «Доброй смены, <имя>!»
 * появляется по буквам, под ним фраза и полоска до перехода на «Главную».
 * Место аватара для «прилёта в меню» считает `PinScreen` по `AVATAR_SIZE` / `AVATAR_LIFT`.
 * В день рождения — «С днём рождения, <имя>!»; конфетти и фанфары запускает `PinScreen`.
 */
export function EntryGreeting({
  phase,
  leaving,
  person,
  phrase,
}: {
  phase: EntryPhase;
  leaving: boolean;
  person: StationPerson;
  phrase: string;
}) {
  const [photoFailed, setPhotoFailed] = useState(false);
  // Ушли из «слияния» раньше времени — сразу аватар: его место нужно полёту в меню.
  const showAvatar = phase !== "merge" || leaving;
  const greeting = phase === "greet";
  const hello = entryHello(person);

  // Буквы по словам: слово не рвётся посередине, если строка не влезает.
  let index = 0;
  const words = hello.split(" ").map((word, w) => {
    const letters = Array.from(word).map((ch) => {
      const delay = 0.1 + index++ * LETTER_STEP_S;
      return (
        <span key={index} className={styles.letter} style={{ animationDelay: `${delay}s` }}>
          {ch}
        </span>
      );
    });
    index++; // пробел тоже занимает шаг, как в макете
    return (
      <span key={w} className="inline-block whitespace-nowrap">
        {letters}
      </span>
    );
  });

  return (
    <>
      {phase === "merge" && !leaving && (
        <div aria-hidden className={cn(styles.merge, "absolute left-1/2 top-1/2 -m-14 size-28 rounded-full bg-brand")} />
      )}

      {showAvatar && (
        <div
          aria-hidden
          className={cn(styles.lift, greeting && styles.lifted, "absolute left-1/2 top-1/2 -m-14 size-28")}
        >
          <svg viewBox="0 0 136 136" className="absolute -inset-3 size-[136px]">
            <circle
              className={cn(styles.avatarRing, "stroke-brand")}
              cx="68"
              cy="68"
              r="65"
              fill="none"
              strokeWidth="3"
              strokeLinecap="round"
              transform="rotate(-90 68 68)"
            />
          </svg>
          <div
            className={cn(
              styles.avatarIn,
              "grid size-28 place-items-center overflow-hidden rounded-full bg-brand/10 text-[38px] font-[650] text-brand",
            )}
          >
            {person.avatarUrl && !photoFailed ? (
              // eslint-disable-next-line @next/next/no-img-element -- адрес уже через оптимизатор (avatarImageUrl)
              <img
                src={person.avatarUrl}
                alt=""
                className="size-full object-cover"
                onError={() => setPhotoFailed(true)}
              />
            ) : (
              person.initials
            )}
          </div>
        </div>
      )}

      {greeting && (
        <div
          className={cn(
            "absolute inset-x-0 top-[calc(50%+40px)] px-6 text-center sm:px-10",
            leaving && styles.greetOut,
          )}
        >
          <h1 aria-label={hello} className="text-[34px] font-bold leading-tight tracking-[-0.8px] sm:text-[46px]">
            <span aria-hidden>
              {words.flatMap((word, i) => (i === 0 ? [word] : [" ", word]))}
            </span>
          </h1>
          <p
            className={cn(
              styles.up,
              "mx-auto mt-3.5 max-w-[560px] text-balance text-xl leading-[1.4] text-muted-foreground",
            )}
            style={{ animationDelay: "0.85s" }}
          >
            {phrase}
          </p>
          <div aria-hidden className={cn(styles.pbar, "mx-auto mt-[26px] h-[3px] w-40 overflow-hidden rounded-sm bg-border")}>
            <div className={cn(styles.pbarFill, "h-full w-full bg-brand")} />
          </div>
        </div>
      )}
    </>
  );
}
