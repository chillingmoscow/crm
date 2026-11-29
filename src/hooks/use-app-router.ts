"use client";

import { useMemo } from "react";
import { useRouter } from "next/navigation";

/**
 * Событие перед программным переходом внутри приложения. Экраны с отложенной
 * записью адреса («Зал», `createUrlQueue`) по нему сбрасывают запись: в Next 15
 * `history.replaceState` становится ACTION_RESTORE и отбросил бы переход,
 * совпади они по времени.
 */
export const APP_NAVIGATE_EVENT = "app:navigate";

export function announceNavigation(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(APP_NAVIGATE_EVENT));
}

/**
 * `useRouter` для программных переходов из общих элементов (сайдбар, палитра,
 * колокольчик, переключатели заведения и юрлица, поиск по базе знаний,
 * «Не сохранять изменения?»):
 * `push`, `replace` и `refresh` сначала объявляют переход (`app:navigate`).
 */
export function useAppRouter(): ReturnType<typeof useRouter> {
  const router = useRouter();
  return useMemo(() => ({
    ...router,
    push: (...args: Parameters<typeof router.push>) => {
      announceNavigation();
      router.push(...args);
    },
    replace: (...args: Parameters<typeof router.replace>) => {
      announceNavigation();
      router.replace(...args);
    },
    refresh: () => {
      announceNavigation();
      router.refresh();
    },
  }), [router]);
}
