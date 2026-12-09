"use client";

import { useEffect, useState } from "react";
import { Receipt, X } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { errorText } from "@/lib/actions/error-text";
import type { HallDayReservation } from "@/lib/hall/map";
import { cashAddedGuests, cashRemoveGuest } from "./hall-actions";
import { useHall } from "./hall-context";
import { useWideScreen } from "./use-reservation-actions";

type Added = { id: string; name: string };

/**
 * Стол уже рассчитан, а касса записала в визит не того: кого она записала и крестик
 * (сегодня и вчера). Пока гости сидят, их правят в «Изменить».
 */
export function CashGuests({ r }: { r: HallDayReservation }) {
  const hall = useHall();
  // На телефоне «Резервы» — только просмотр.
  const wide = useWideScreen();
  const can = hall.day.canManage && wide && r.state === "finished";
  // Список гостей визита изменился — спрашиваем заново.
  const people = [r.guest?.id, ...r.companions.map((c) => c.id)].join();
  const [guests, setGuests] = useState<Added[]>([]);
  const [target, setTarget] = useState<Added | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setGuests([]);
    if (!can) return;
    let alive = true;
    // Не ответило — блока просто нет, он появится при следующем открытии.
    cashAddedGuests(r.id)
      .then((out) => { if (alive && out.ok) setGuests(out.data); })
      .catch(() => {});
    return () => { alive = false; };
  }, [can, r.id, people]);

  const remove = async () => {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      await hall.apply(await cashRemoveGuest(r.id, target.id));
      toast.success("Гость убран из визита");
      setTarget(null);
    } catch (e) {
      setError(errorText(e, "Не удалось убрать гостя"));
    } finally {
      setBusy(false);
    }
  };

  if (!can || (guests.length === 0 && !target)) return null;
  return (
    <div className="rounded-lg bg-muted p-3">
      <p className="mb-1 flex items-center gap-2 text-[13px] text-muted-foreground">
        <Receipt className="size-4 shrink-0" />
        Записаны по кассе
      </p>
      <ul>
        {guests.map((g) => (
          <li key={g.id} className="flex items-center justify-between gap-3">
            <span className="min-w-0 break-words text-sm">{g.name}</span>
            <Button variant="ghost" size="icon" aria-label={`Убрать: ${g.name}`} onClick={() => { setError(null); setTarget(g); }}>
              <X />
            </Button>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={target !== null}
        onOpenChange={(o) => { if (!o && !busy) setTarget(null); }}
        tone="destructive"
        title="Убрать из визита?"
        description={target?.name}
        consequences={[{ kind: "info", text: "Визит пропадёт из истории этого гостя. Вернуть его в визит будет нельзя" }]}
        confirmLabel="Убрать"
        busy={busy}
        error={error}
        onConfirm={() => void remove()}
      />
    </div>
  );
}
