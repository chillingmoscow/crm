"use client";

import { LogOut, Monitor } from "lucide-react";
import { Button } from "@/components/ui/button";
import { WORKSTATION_BAR_HEIGHT } from "./bar-height";
import { useEndWork } from "./use-end-work";
import { useWorkstationHeartbeat } from "./use-workstation-heartbeat";

type Props = {
  stationName: string;
  venueName: string;
  userName: string;
};

/**
 * Полоса рабочей станции над приложением: где мы и кто вошёл.
 *
 * Экран на станции не блокируется, поэтому крупное имя вошедшего —
 * единственное, что не даёт следующему за стойкой работать под чужим
 * именем (дизайн станции, §3). Отсюда fixed на всю ширину, как у полосы
 * режима просмотра: не уезжает при прокрутке. Слой z-40 — над содержимым и
 * липкой шапкой (z-30), но под затемнением и окнами Dialog/Sheet (z-50).
 * Здесь же сигнал присутствия станции.
 */
export function WorkstationBar({ stationName, venueName, userName }: Props) {
  useWorkstationHeartbeat();
  const { pending, end } = useEndWork();
  const caption = ["Рабочая станция", stationName, venueName].filter(Boolean).join(" · ");

  return (
    <div
      className="fixed inset-x-0 top-0 z-40 flex items-center gap-3 border-b border-border bg-background px-4 md:px-6"
      style={{ height: WORKSTATION_BAR_HEIGHT }}
    >
      <Monitor className="size-5 shrink-0 text-muted-foreground" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] leading-snug text-muted-foreground">{caption}</span>
        <span className="truncate text-xl font-semibold leading-tight">
          Работает: {userName || "сотрудник"}
        </span>
      </div>
      <Button variant="outline" disabled={pending} onClick={end} className="shrink-0">
        <LogOut />
        <span className="max-sm:sr-only">Завершить работу</span>
      </Button>
    </div>
  );
}
