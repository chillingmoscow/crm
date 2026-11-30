"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeft, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { openCommandPalette } from "@/components/shared/command-palette";

/**
 * Страница «не найдено»: цифры прокручиваются барабаном с лёгким размытием и
 * по очереди садятся в «404» (как досчёт сумм в приложении), следом всплывает
 * текст. Анимация целиком на CSS (`.odometer-roll` / `.odometer-blur` в
 * globals.css), поэтому сервер присылает готовую разметку; при «Уменьшить
 * движение» цифры сразу стоят на месте.
 *
 * `inShell` — страница внутри приложения (меню и палитра ⌘K): вторая кнопка
 * открывает поиск. Снаружи палитры нет — вторая кнопка возвращает назад.
 */

/** Цифра, сколько полных оборотов до неё и длительность прокрутки. */
const REELS = [
  { digit: 4, turns: 2, duration: 1900 },
  { digit: 0, turns: 3, duration: 2250 },
  { digit: 4, turns: 4, duration: 2600 },
] as const;

/** Текст всплывает, когда последний барабан почти доехал. */
const CAPTION_DELAY_MS = 1700;

export function NotFoundView({ inShell = false }: { inShell?: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const [mod, setMod] = useState("Ctrl");
  useEffect(() => {
    if (/Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)) setMod("⌘");
  }, []);

  return (
    <div
      className={
        inShell
          ? "flex min-h-[70vh] flex-col items-center justify-center px-6 py-12 text-center"
          : "flex min-h-dvh flex-col items-center justify-center px-6 py-12 text-center"
      }
    >
      <div
        role="img"
        aria-label="404"
        className="flex select-none text-[96px] font-semibold tracking-[-0.04em] text-foreground tabular-nums sm:text-[144px]"
        style={{ "--odo-row": "1.15em" } as React.CSSProperties}
      >
        {REELS.map(({ digit, turns, duration }, i) => {
          const steps = turns * 10 + digit;
          return (
            <span
              key={i}
              aria-hidden
              // Края окна барабана растворяются: цифры приходят из ниоткуда.
              className="block h-[var(--odo-row)] overflow-hidden [mask-image:linear-gradient(transparent,#000_18%,#000_82%,transparent)]"
            >
              <span
                className="odometer-roll block"
                style={
                  { "--odo-steps": steps, "--odo-duration": `${duration}ms` } as React.CSSProperties
                }
              >
                <span className="odometer-blur flex flex-col" style={{ "--odo-duration": `${duration}ms` } as React.CSSProperties}>
                  {Array.from({ length: steps + 1 }, (_, k) => (
                    <span key={k} className="block h-[var(--odo-row)] leading-[var(--odo-row)]">
                      {k % 10}
                    </span>
                  ))}
                </span>
              </span>
            </span>
          );
        })}
      </div>

      <div
        className="motion-rise mt-6 flex max-w-md flex-col items-center gap-2"
        style={{ animationDelay: `${CAPTION_DELAY_MS}ms` }}
      >
        <h1 className="text-[28px] font-semibold leading-tight tracking-tight text-foreground">
          Такой страницы нет
        </h1>
        <p className="text-sm text-muted-foreground">Ссылка устарела или в адресе опечатка</p>
        {pathname && pathname !== "/" ? (
          <p className="max-w-full truncate rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">
            {pathname}
          </p>
        ) : null}
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <Button asChild>
            <Link href="/dashboard">На главную</Link>
          </Button>
          {inShell ? (
            <Button variant="outline" onClick={openCommandPalette}>
              <Search />
              Найти раздел
              <kbd className="hide-on-coarse-pointer ml-1 rounded-sm border border-border bg-muted px-1.5 py-px font-mono text-xs font-semibold text-muted-foreground">
                {mod} K
              </kbd>
            </Button>
          ) : (
            <Button variant="outline" onClick={() => router.back()}>
              <ArrowLeft />
              Назад
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
