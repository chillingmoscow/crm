import Link from "next/link";
import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";

/**
 * Шапка главной станции: «Смена · понедельник, 30 ноября», под ней
 * «<заведение> · рабочий день с 09:00 до 09:00»; справа «Новый резерв» —
 * открывает создание резерва в «Резервах».
 */
export function StationHeader({
  date,
  venueName,
  dayStartHour,
  canCreateReservation,
}: {
  /** «понедельник, 30 ноября». */
  date: string;
  venueName: string;
  /** null — не удалось узнать: строка без границ дня. */
  dayStartHour: number | null;
  canCreateReservation: boolean;
}) {
  const hour = dayStartHour === null ? null : `${String(dayStartHour).padStart(2, "0")}:00`;
  const sub = [venueName, hour ? `рабочий день с ${hour} до ${hour}` : null].filter(Boolean).join(" · ");
  return (
    <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
      <div className="min-w-0">
        <h1 className="text-[28px] font-bold leading-[1.2] tracking-[-0.5px] sm:text-[36px]">Смена · {date}</h1>
        {sub ? <p className="mt-1 text-sm text-muted-foreground">{sub}</p> : null}
      </div>
      {canCreateReservation ? (
        <Button asChild className="shrink-0 self-start md:self-auto">
          <Link href="/crm/hall?create=reservation">
            <Plus />
            Новый резерв
          </Link>
        </Button>
      ) : null}
    </div>
  );
}
