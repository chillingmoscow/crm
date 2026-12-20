"use client";

import { useTransition } from "react";
import { endWork } from "@/app/workstation/actions";
import { clearDeployDrafts } from "@/lib/deploy/client";

/**
 * «Завершить работу» на станции: закрыть вход и уйти на экран станции.
 *
 * Полная перезагрузка, а не переход роутера: вход сменился, Router Cache и
 * RSC прошлого входа сбрасываются. Если ответ не дошёл (сеть), исход
 * неизвестен — тоже уходим на /workstation: экран станции сам скажет правду
 * (вход ещё открыт — вернёт в «Зал», закрыт — попросит ПИН).
 */
export function useEndWork(): { pending: boolean; end: () => void } {
  const [pending, startTransition] = useTransition();
  const end = () => {
    // Черновики форм и ключи запросов этого входа следующему человеку не достаются.
    clearDeployDrafts();
    startTransition(async () => {
      let next = "/workstation";
      try {
        next = (await endWork()).next;
      } catch {
        // исход неизвестен — решит экран станции
      }
      window.location.assign(next);
    });
  };
  return { pending, end };
}
