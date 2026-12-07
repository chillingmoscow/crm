"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Flame, ReceiptText } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { LateArrivalDialog, type LateArrivalAsk } from "@/app/(dashboard)/crm/hall/_components/late-arrival-dialog";
import { ackHallAlert, finishFromAlert, loadHallAlerts, seatFromAlert, undoFromAlert } from "@/app/(dashboard)/station/actions";
import { unwrapAction } from "@/lib/actions/result";
import { errorText } from "@/lib/actions/error-text";
import { deploySafe } from "@/lib/deploy/client";
import {
  alertLateMinutes,
  hallAlertKey,
  hideAcked,
  hookahAlertItems,
  orderMatchText,
  paidAlertText,
  serverClockOffset,
  stationSeatErrorText,
  type HallAlerts,
  type OrderMatchAlert,
  type PaidAlert,
} from "@/lib/hall/alerts";
import { firstWord } from "@/lib/hall/guest-name";
import { lateNeedsChoice } from "@/lib/hall/status";
import { isNetworkOffline } from "@/lib/workstation/network";

import { useStationVenuePulse } from "./workstation-mode";

/**
 * Кальян наступает по времени, а не по записи: пока вкладка видна — опрос раз в 30 с
 * вдобавок к пульсу; скрытая вкладка не опрашивает (вернулись — перечитать сразу).
 */
const POLL_MS = 30_000;

/** «Передал(а)»: старое действие после выкатки — перезагрузка страницы, как у других форм. */
const ackHookah = deploySafe(async (reservationId: string) => unwrapAction(await ackHallAlert(reservationId, "hookah")));
/** «Нет» в подсказке «это резерв?». */
const declineMatch = deploySafe(async (m: OrderMatchAlert) =>
  unwrapAction(await ackHallAlert(m.reservationId, "order_match", m.orderId)));
/** «Да, посадить»: обычная посадка резерва. */
const seatMatch = deploySafe(async (m: OrderMatchAlert, late: boolean | undefined) => unwrapAction(await seatFromAlert(m, late)));

/** «Стол рассчитан»: «Закрыть стол» и «Ещё сидят». */
const closePaid = deploySafe(async (a: PaidAlert) => unwrapAction(await finishFromAlert(a)));
const keepPaid = deploySafe(async (a: PaidAlert) => unwrapAction(await ackHallAlert(a.reservationId, "paid")));

/** «Отменить» после «Да, посадить» и «Закрыть стол». */
const undoAlert = deploySafe(async (reservationId: string, revision: number) =>
  unwrapAction(await undoFromAlert({ reservationId, revision })));
/** Кнопка «Отменить» живёт столько же, сколько в «Резервах». */
const UNDO_TOAST_MS = 15_000;

const matchKey = (m: OrderMatchAlert) => hallAlertKey("order_match", m.reservationId, m.orderId);

/** «HH:MM» → минуты дня (для текста окна опоздания). */
function clockMin(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

const EMPTY: HallAlerts = { hookah: [], matches: [], paid: [], now: null };

/**
 * Напоминания станции из «Резервов» — карточки стопкой в правом нижнем углу, над
 * подсказками `StationCorner`: «Кальян к приходу» — подписанными строками (стол, гость, время,
 * что приготовить) и «Передал(а)»; «Похоже, пришёл Алексей (резерв на 15:00, стол 8)?» — «Да, посадить» / «Нет».
 * Читает `loadHallAlerts` при монтировании, на пульс раздела резервов и раз в 30 с. Ответ
 * убирает карточку сразу; база шлёт пульс, и она уходит с других вкладок станции; при ошибке
 * карточка возвращается с текстом. Пока открыто окно отметки — не показываются.
 *
 * «Да, посадить» — та же посадка, что «Пришли» в «Резервах»: опоздание больше 15 минут —
 * сначала вопрос (`LateArrivalDialog`). Сама подсказка никого не сажает.
 */
export function StationHallAlerts({
  canAck,
  hidden,
}: {
  /** Право `crm.manage_reservations`: без него «Передал(а)», «Да, посадить» и «Нет» не показываем. */
  canAck: boolean;
  /** Открыто окно отметки прихода. */
  hidden: boolean;
}) {
  const [alerts, setAlerts] = useState<HallAlerts>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Отмеченные здесь, пока запись идёт: ответ, прочитанный до записи, их не вернёт.
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const seq = useRef(0);
  // Насколько часы базы впереди часов устройства: опоздание — по времени базы.
  const clockOffset = useRef(0);
  // Подсказки «это резерв?», по которым идёт посадка (кнопки заняты).
  const [seating, setSeating] = useState<ReadonlySet<string>>(() => new Set());
  // Открытый вопрос об опоздании; флаг в ref — двойное нажатие приходит раньше перерисовки.
  const [lateFor, setLateFor] = useState<{ m: OrderMatchAlert; lateMin: number } | null>(null);
  const [lateBusy, setLateBusy] = useState(false);
  const lateBusyRef = useRef(false);

  const reload = useCallback(async () => {
    if (isNetworkOffline()) return;
    const my = ++seq.current;
    const res = await loadHallAlerts();
    // Сбой чтения — оставляем, что было: следующий опрос или пульс перечитает.
    if (my === seq.current && res.ok) {
      clockOffset.current = serverClockOffset(res.data.now, Date.now());
      setAlerts(res.data);
    }
  }, []);

  const pulse = useStationVenuePulse();
  useEffect(
    () =>
      pulse?.listen((section) => {
        if (section === null || section === "reservations" || section === "orders") void reload();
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

  const setFlag = (set: typeof setPending, key: string, on: boolean) =>
    set((s) => {
      const next = new Set(s);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const clearError = (key: string) =>
    setErrors((e) => {
      const next = { ...e };
      delete next[key];
      return next;
    });

  /** «Нет»: подсказка по этому заказу уходит; стол остаётся «Занят по кассе». */
  const decline = async (m: OrderMatchAlert) => {
    const key = matchKey(m);
    setFlag(setPending, key, true);
    clearError(key);
    try {
      await declineMatch(m);
      setAlerts((a) => ({ ...a, matches: a.matches.filter((x) => matchKey(x) !== key) }));
      void reload();
    } catch (e) {
      setErrors((prev) => ({ ...prev, [key]: errorText(e, "Не удалось отметить") }));
    }
    setFlag(setPending, key, false);
  };

  /** Уведомление об удачном действии с «Отменить». */
  const doneToast = (text: string, reservationId: string, revision: number, undone: string) =>
    toast.success(text, {
      duration: UNDO_TOAST_MS,
      action: {
        label: "Отменить",
        onClick: () =>
          void undoAlert(reservationId, revision)
            .then(() => toast.success(undone))
            .catch((e) => toast.error(stationSeatErrorText(errorText(e, "Не удалось отменить"))))
            .finally(() => void reload()),
      },
    });

  /** «Закрыть стол» из напоминания. */
  const closeTable = async (a: PaidAlert) => {
    const res = await closePaid(a);
    const where = a.tables.length > 1 ? `Столы ${a.tables.join(", ")} свободны` : `Стол ${a.tables[0] ?? ""} свободен`;
    doneToast(where, a.reservationId, res.revision, "Гости снова за столом");
  };

  /** Ответ на «стол рассчитан»: карточка уходит сразу, при ошибке возвращается с текстом. */
  const answerPaid = async (a: PaidAlert, run: (a: PaidAlert) => Promise<unknown>, fallback: string) => {
    const key = hallAlertKey("paid", a.reservationId);
    setFlag(setPending, key, true);
    clearError(key);
    try {
      await run(a);
      setAlerts((x) => ({ ...x, paid: x.paid.filter((p) => p.reservationId !== a.reservationId) }));
      void reload();
    } catch (e) {
      setErrors((prev) => ({ ...prev, [key]: stationSeatErrorText(errorText(e, fallback)) }));
      void reload();
    }
    setFlag(setPending, key, false);
  };

  /** Посадка; `late` — ответ на вопрос об опоздании (без вопроса — не передаётся). */
  const seat = async (m: OrderMatchAlert, late: boolean | undefined): Promise<boolean> => {
    const key = matchKey(m);
    setFlag(setSeating, key, true);
    // Прежняя ошибка «Нет» к посадке не относится: исход посадки — уведомлением.
    clearError(key);
    try {
      const res = await seatMatch(m, late);
      setAlerts((a) => ({ ...a, matches: a.matches.filter((x) => x.reservationId !== m.reservationId) }));
      const where = m.tables.length > 1 ? `столами ${m.tables.join(", ")}` : `столом ${m.tables[0] ?? m.tableCode}`;
      // Опоздание — то, что записала база; не записано — ни слова о нём.
      const lateMin = res.lateMin ?? 0;
      doneToast(
        `${firstWord(m.guest) ?? "Гости"} за ${where}${lateMin > 0 ? ` · опоздание ${lateMin} мин записано в историю` : ""}`,
        m.reservationId, res.revision, "Посадка отменена",
      );
      void reload();
      return true;
    } catch (e) {
      // Карточка могла устареть (резерв изменили) — перечитать; текст — уведомлением, карточка может уйти.
      toast.error(stationSeatErrorText(errorText(e, "Не удалось посадить гостей")));
      void reload();
      return false;
    } finally {
      setFlag(setSeating, key, false);
    }
  };

  /** «Да, посадить»: опоздание больше 15 минут — сначала вопрос, как «Пришли» в «Резервах». */
  const confirmMatch = (m: OrderMatchAlert) => {
    if (seating.has(matchKey(m)) || lateFor) return;
    const lateMin = alertLateMinutes(m.startsAt, Date.now(), clockOffset.current);
    if (lateNeedsChoice(lateMin)) setLateFor({ m, lateMin });
    else void seat(m, undefined);
  };

  // Резерв изменили, пока открыт вопрос (посадили, перенесли с другого устройства, ответили
  // «Нет»): окно закрывается — ответ ушёл бы не к тому резерву.
  const askedLive = lateFor
    ? alerts.matches.find((x) => x.reservationId === lateFor.m.reservationId && x.revision === lateFor.m.revision) ?? null
    : null;
  useEffect(() => {
    if (!lateFor || lateBusyRef.current || askedLive) return;
    setLateFor(null);
    toast.info("Резерв уже в другом состоянии");
  }, [lateFor, askedLive]);

  const lateAsk: LateArrivalAsk | null = lateFor && {
    r: { guest: lateFor.m.guest ? { name: lateFor.m.guest } : null, startMin: clockMin(lateFor.m.time) },
    lateMin: lateFor.lateMin,
    busy: lateBusy,
    choose: (late: boolean) => {
      if (lateBusyRef.current) return;
      lateBusyRef.current = true;
      setLateBusy(true);
      void seat(lateFor.m, late).then(() => {
        lateBusyRef.current = false;
        setLateBusy(false);
        setLateFor(null);
      });
    },
    cancel: () => {
      if (!lateBusyRef.current) setLateFor(null);
    },
  };

  const visible = hideAcked(alerts, pending);
  const shown = visible.hookah;
  const matches = visible.matches;
  const dialog = <LateArrivalDialog ask={lateAsk} />;
  if (hidden || (shown.length === 0 && matches.length === 0 && visible.paid.length === 0)) return dialog;

  return (
    <>
      {dialog}
      <ul aria-label="Напоминания" className="flex w-full flex-col gap-2">
        {matches.map((m) => {
          const key = matchKey(m);
          const error = errors[key];
          const busy = seating.has(key);
          return (
            <li
              key={key}
              role="status"
              className="motion-float-up pointer-events-auto rounded-lg border bg-card p-3 shadow-md lg:p-4"
            >
              <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <ReceiptText className="size-3.5 shrink-0 text-brand" aria-hidden />
                Заказ на столе резерва
              </p>
              <p className="mt-1.5 text-[13px] leading-snug lg:text-sm">{orderMatchText(m)}</p>
              {error && <p className="mt-1 text-xs text-destructive lg:mt-1.5">{error}</p>}
              {canAck && (
                <div className="mt-2.5 flex gap-2 lg:mt-3">
                  <Button type="button" size="sm" disabled={busy} onClick={() => confirmMatch(m)}>
                    Да, посадить
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void decline(m)}>
                    Нет
                  </Button>
                </div>
              )}
            </li>
          );
        })}
        {visible.paid.map((a) => {
          const error = errors[hallAlertKey("paid", a.reservationId)];
          return (
            <li
              key={`paid:${a.reservationId}`}
              role="status"
              className="motion-float-up pointer-events-auto rounded-lg border bg-card p-3 shadow-md lg:p-4"
            >
              <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <ReceiptText className="size-3.5 shrink-0 text-brand" aria-hidden />
                Оплачено на кассе
              </p>
              <p className="mt-1.5 text-[13px] leading-snug lg:text-sm">{paidAlertText(a)}</p>
              {error && <p className="mt-1 text-xs text-destructive lg:mt-1.5">{error}</p>}
              {canAck && (
                <div className="mt-2.5 flex gap-2 lg:mt-3">
                  <Button type="button" size="sm" onClick={() => void answerPaid(a, closeTable, "Не удалось закрыть стол")}>
                    Закрыть стол
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => void answerPaid(a, keepPaid, "Не удалось отметить")}>
                    Ещё сидят
                  </Button>
                </div>
              )}
            </li>
          );
        })}
        {shown.map((a) => {
          const error = errors[hallAlertKey("hookah", a.reservationId)];
          return (
            // Подписанные строки (стол, гость, время, что приготовить), по одной на строку:
            // склеенное через « · » мастер читает дольше (замечание 01.12.2026).
            <li
              key={a.reservationId}
              role="status"
              className="motion-float-up pointer-events-auto rounded-lg border bg-card p-3 shadow-md lg:p-4"
            >
              <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Flame className="size-3.5 shrink-0 text-brand" aria-hidden />
                Кальян к приходу
              </p>
              <dl className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-[13px] leading-snug lg:text-sm">
                {hookahAlertItems(a).map((item) => (
                  <div key={item.label} className="contents">
                    <dt className="text-muted-foreground">{item.label}</dt>
                    <dd className="break-words font-medium">{item.value}</dd>
                  </div>
                ))}
              </dl>
              {error && <p className="mt-1 text-xs text-destructive lg:mt-1.5">{error}</p>}
              {canAck && (
                <Button type="button" size="sm" className="mt-2.5 lg:mt-3" onClick={() => void handOver(a.reservationId)}>
                  Передал(а)
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
