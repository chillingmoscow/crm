"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Flame } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ackHallAlert, loadHallAlerts } from "@/app/(dashboard)/station/actions";
import { unwrapAction } from "@/lib/actions/result";
import { errorText } from "@/lib/actions/error-text";
import { deploySafe } from "@/lib/deploy/client";
import { hallAlertKey, hideAcked, hookahAlertText, type HallAlerts } from "@/lib/hall/alerts";
import { isNetworkOffline } from "@/lib/workstation/network";

import { useStationVenuePulse } from "./workstation-mode";

/**
 * Кальян наступает по времени, а не по записи: пока вкладка видна — опрос раз в 30 с
 * вдобавок к пульсу; скрытая вкладка не опрашивает (вернулись — перечитать сразу).
 */
const POLL_MS = 30_000;

/** «Передал(а)»: старое действие после выкатки — перезагрузка страницы, как у других форм. */
const ackHookah = deploySafe(async (reservationId: string) => unwrapAction(await ackHallAlert(reservationId, "hookah")));

const EMPTY: HallAlerts = { hookah: [], matches: [] };

/**
 * Напоминания станции из «Резервов» — карточки стопкой в правом нижнем углу, над
 * подсказками `StationCorner`: «Приготовить кальян к 19:30 — Анастасия, стол 8 · …» и
 * «Передал(а)». Читает `loadHallAlerts` при монтировании, на пульс раздела резервов и
 * раз в 30 с. «Передал(а)» убирает карточку сразу; база шлёт пульс, и она уходит с других
 * вкладок станции; при ошибке карточка возвращается с текстом. Пока открыто окно отметки —
 * не показываются.
 */
export function StationHallAlerts({
  canAck,
  hidden,
}: {
  /** Право `crm.manage_reservations`: без него «Передал(а)» не показываем. */
  canAck: boolean;
  /** Открыто окно отметки прихода. */
  hidden: boolean;
}) {
  const [alerts, setAlerts] = useState<HallAlerts>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Отмеченные здесь, пока запись идёт: ответ, прочитанный до записи, их не вернёт.
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const seq = useRef(0);

  const reload = useCallback(async () => {
    if (isNetworkOffline()) return;
    const my = ++seq.current;
    const res = await loadHallAlerts();
    // Сбой чтения — оставляем, что было: следующий опрос или пульс перечитает.
    if (my === seq.current && res.ok) setAlerts(res.data);
  }, []);

  const pulse = useStationVenuePulse();
  useEffect(
    () =>
      pulse?.listen((section) => {
        if (section === null || section === "reservations") void reload();
      }),
    [pulse, reload],
  );
  useEffect(() => {
    void reload();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [reload]);

  const handOver = async (reservationId: string) => {
    const key = hallAlertKey("hookah", reservationId);
    setPending((s) => new Set(s).add(key));
    setErrors((e) => {
      const next = { ...e };
      delete next[key];
      return next;
    });
    try {
      await ackHookah(reservationId);
      setAlerts((a) => ({ ...a, hookah: a.hookah.filter((x) => x.reservationId !== reservationId) }));
      void reload();
    } catch (e) {
      setErrors((prev) => ({ ...prev, [key]: errorText(e, "Не удалось отметить") }));
    }
    setPending((s) => {
      const next = new Set(s);
      next.delete(key);
      return next;
    });
  };

  const shown = hideAcked(alerts, pending).hookah;
  if (hidden || shown.length === 0) return null;

  return (
    <ul aria-label="Напоминания" className="flex w-full flex-col gap-2">
      {shown.map((a) => {
        const error = errors[hallAlertKey("hookah", a.reservationId)];
        return (
          // Узкий экран — компактная строка (значок, текст, кнопка справа), широкий — карточка.
          <li
            key={a.reservationId}
            role="status"
            className="motion-float-up pointer-events-auto flex items-center gap-3 rounded-lg border bg-card p-3 shadow-md lg:block lg:p-4"
          >
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Flame className="size-3.5 shrink-0 text-brand" aria-hidden />
              <span className="sr-only lg:not-sr-only">Кальян к приходу</span>
            </p>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] leading-snug lg:mt-1.5 lg:text-sm">{hookahAlertText(a)}</p>
              {error && <p className="mt-1 text-xs text-destructive lg:mt-1.5">{error}</p>}
            </div>
            {canAck && (
              <Button type="button" size="sm" className="shrink-0 lg:mt-3" onClick={() => void handOver(a.reservationId)}>
                Передал(а)
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
