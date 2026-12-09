"use client";

import { createContext, useContext, type ReactNode } from "react";

import { useOverviewOpen } from "@/components/shared/overview-toggle";
import { OVERVIEW_KEYS } from "@/lib/ui/overview-pref";

type ActOverview = { open: boolean; setOpen: (open: boolean) => void };

const ActOverviewContext = createContext<ActOverview | null>(null);

/**
 * «Обзор» акта (плитки недостачи и излишка, баланс, топ позиций): переключатель
 * стоит в строке вкладок шапки, а сворачиваемый блок — на вкладке «Итоги», поэтому
 * состояние общее для layout. Выбор помнится в браузере.
 */
export function ActOverviewProvider({ initialOpen, children }: { initialOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useOverviewOpen(OVERVIEW_KEYS.inventoryAct, initialOpen);
  return <ActOverviewContext.Provider value={{ open, setOpen }}>{children}</ActOverviewContext.Provider>;
}

/** Без провайдера «Обзор» открыт и переключить его нельзя. */
export function useActOverview(): ActOverview {
  return useContext(ActOverviewContext) ?? { open: true, setOpen: () => {} };
}
