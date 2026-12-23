"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { unwrapAction } from "@/lib/actions/result";
import { formatRub } from "@/components/shared/money";
import type { StatusTone } from "@/components/ui/status-badge";
import { formatDayMonthTime } from "@/lib/format/date";
import { countRu } from "@/lib/format/plural";
import { salesErrorText } from "@/lib/sales/errors";
import {
  loadSettlementPanel,
  requestSettlement,
  type SettlementPanelData,
} from "../settlement-actions";
import {
  loadCashControl,
  requestCashControl,
  type CashDayData,
} from "../cash-control-actions";
import {
  loadCashMovements,
  requestCashMovements,
  type MovementDayData,
} from "../cash-movement-actions";
import {
  loadFinanceExecutionDay,
  retryNativeFinance,
  type FinanceExecutionDay,
} from "../native-finance-actions";
import type { NativeFinanceKind } from "@/lib/finance/native-plan";

/**
 * Четыре сверки дня (поступления, касса, инкассации, проведение) — одно
 * состояние на экран смены: его читают и «Сверки дня» в сводке, и вкладка
 * «Касса». Пока идёт проверка, данные перечитываются раз в 5 секунд, иначе —
 * раз в 30 секунд и только на видимой вкладке браузера.
 */
type Polled<T> = {
  /** Первая загрузка закончилась (данные или ошибка). */
  loaded: boolean;
  /** `null` — сверка этому пользователю недоступна. */
  data: T | null;
  error: string | null;
  reload: () => Promise<void>;
};

function usePolled<T>(
  key: string,
  load: () => Promise<T | null>,
  pendingOf: (data: T) => boolean,
  fallback: string,
): Polled<T> {
  const [state, setState] = useState<{
    key: string;
    data: T | null;
    error: string | null;
  } | null>(null);
  const loader = useRef(load);
  loader.current = load;
  // Одно чтение за раз. Просьба перечитать во время чтения (например, сразу
  // после запуска сверки) не теряется: ответ, начатый до неё, может быть
  // старым, поэтому чтение повторяется, и ждущий получает уже свежие данные.
  const inFlight = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  const reload = useCallback((): Promise<void> => {
    if (inFlight.current) {
      again.current = true;
      return inFlight.current;
    }
    const run = (async () => {
      do {
        again.current = false;
        try {
          const data = await loader.current();
          setState({ key, data, error: null });
        } catch (e) {
          setState((old) => ({
            key,
            data: old?.key === key ? old.data : null,
            error: salesErrorText(e instanceof Error ? e.message : null, fallback),
          }));
        }
      } while (again.current);
    })();
    inFlight.current = run.finally(() => {
      inFlight.current = null;
    });
    return inFlight.current;
  }, [key, fallback]);
  const current = state?.key === key ? state : null;
  const pending = !!current?.data && pendingOf(current.data);
  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => {
    const timer = setInterval(
      () => {
        if (document.visibilityState === "visible") void reload();
      },
      pending ? 5000 : 30000,
    );
    return () => clearInterval(timer);
  }, [reload, pending]);
  return {
    loaded: !!current,
    data: current?.data ?? null,
    error: current?.error ?? null,
    reload,
  };
}

const running = (state?: string | null) =>
  state === "pending" || state === "running";

export type DayChecks = ReturnType<typeof useDayChecks>;

export function useDayChecks(venueId: string, date: string) {
  const key = `${venueId}:${date}`;
  const settlement = usePolled<SettlementPanelData>(
    key,
    async () => unwrapAction(await loadSettlementPanel(venueId, date)),
    (d) => running(d.job?.state),
    "Не удалось загрузить поступления",
  );
  const cash = usePolled<CashDayData>(
    key,
    async () => unwrapAction(await loadCashControl(venueId, date)),
    (d) => running(d.job?.state),
    "Не удалось загрузить контроль кассы",
  );
  const movements = usePolled<MovementDayData>(
    key,
    () => loadCashMovements(venueId, date),
    (d) => running(d.job?.state),
    "Не удалось загрузить кассовые операции",
  );
  const finance = usePolled<FinanceExecutionDay>(
    key,
    async () => unwrapAction(await loadFinanceExecutionDay(venueId, date)),
    (d) => d.jobs.some((j) => running(j.state)),
    "Не удалось загрузить проведение операций",
  );
  const [busy, setBusy] = useState(false);

  // «Сверить всё» запускает те сверки, что доступны пользователю: поступления
  // и проведение сверяет владелец (их загрузка без права возвращает пусто),
  // кассу и инкассации — тот, у кого `canManage`.
  const canSettle = !!settlement.data && settlement.data.configured;
  const canCash = !!cash.data?.canManage;
  const canMovements = !!movements.data?.canManage;
  const canCheck = canSettle || canCash || canMovements;
  const checking =
    busy ||
    running(settlement.data?.job?.state) ||
    running(cash.data?.job?.state) ||
    running(movements.data?.job?.state);

  const checkAll = async () => {
    setBusy(true);
    try {
      const runs: Promise<unknown>[] = [];
      if (canSettle)
        runs.push(requestSettlement(venueId, date).then(unwrapAction));
      if (canCash)
        runs.push(requestCashControl(venueId, date).then(unwrapAction));
      if (canMovements) runs.push(requestCashMovements(venueId, date));
      const results = await Promise.allSettled(runs);
      await Promise.all([
        settlement.reload(),
        cash.reload(),
        movements.reload(),
        finance.reload(),
      ]);
      const failed = results.find(
        (r): r is PromiseRejectedResult => r.status === "rejected",
      );
      return failed
        ? {
            ok: false as const,
            message: salesErrorText(
              failed.reason instanceof Error ? failed.reason.message : null,
              "Не удалось запустить сверку",
            ),
          }
        : { ok: true as const };
    } finally {
      setBusy(false);
    }
  };

  const retryFinance = async (kind: NativeFinanceKind) => {
    setBusy(true);
    try {
      unwrapAction(await retryNativeFinance(venueId, date, kind));
      await finance.reload();
    } finally {
      setBusy(false);
    }
  };

  return {
    settlement,
    cash,
    movements,
    finance,
    canCheck,
    checking,
    busy,
    checkAll,
    retryFinance,
  };
}

/** Итог одной сверки: бейдж, подпись под ним; `null` — сверка недоступна. */
export type CheckSummary = {
  label: string;
  tone: StatusTone;
  hint?: string;
  /** Сверка ещё грузится: на месте итога — заготовка. */
  loading?: true;
} | null;

const rub = (value: number) => formatRub(value, { fraction: "auto" });

export function settlementSummary(c: DayChecks): CheckSummary {
  const { loaded, data, error } = c.settlement;
  if (!loaded) return { label: "Загружаем", tone: "neutral", loading: true };
  if (error) return { label: "Ошибка загрузки", tone: "danger", hint: error };
  if (!data) return null;
  if (!data.configured)
    return { label: "Не настроено", tone: "neutral", hint: "Счета и статьи не выбраны" };
  if (running(data.job?.state)) return { label: "Сверяем", tone: "info" };
  if (data.job?.error || data.problem)
    return {
      label: "Нужна проверка",
      tone: "danger",
      hint: salesErrorText(data.job?.error) ?? data.problem ?? undefined,
    };
  if (!data.checkedAt) return { label: "Не сверено", tone: "neutral" };
  const total = data.rows.reduce((s, r) => s + r.amount, 0);
  const hint = `${countRu(data.receipts, "чек", "чека", "чеков")} на ${rub(total)}`;
  const open = data.rows.filter(
    (r) => r.state !== "matched" && r.state !== "cancelled",
  ).length;
  if (open || data.extraCount)
    return {
      label: `Расхождений: ${open + data.extraCount}`,
      tone: "warning",
      hint,
    };
  return { label: "Совпадает", tone: "success", hint };
}

export function cashSummary(c: DayChecks): CheckSummary {
  const { loaded, data, error } = c.cash;
  if (!loaded) return { label: "Загружаем", tone: "neutral", loading: true };
  if (error) return { label: "Ошибка загрузки", tone: "danger", hint: error };
  if (!data) return null;
  const hint = `допустимо ±${rub(data.rules.thresholdCents / 100)}`;
  if (running(data.job?.state)) return { label: "Проверяем", tone: "info", hint };
  if (data.job?.error || data.problem)
    return {
      label: "Нужна проверка",
      tone: "danger",
      hint: salesErrorText(data.job?.error) ?? data.problem ?? undefined,
    };
  if (!data.checkedAt) return { label: "Не проверено", tone: "neutral", hint };
  if (!data.reports.length) return { label: "Кассовых смен нет", tone: "neutral" };
  const shortage = data.results
    .filter((r) => r.state === "shortage")
    .reduce((s, r) => s + (r.diff ?? 0), 0);
  const overage = data.results
    .filter((r) => r.state === "overage")
    .reduce((s, r) => s + (r.diff ?? 0), 0);
  if (shortage)
    return { label: `Недостача ${rub(Math.abs(shortage) / 100)}`, tone: "danger", hint };
  if (overage) return { label: `Излишек ${rub(overage / 100)}`, tone: "warning", hint };
  if (data.results.some((r) => r.state === "unknown"))
    return { label: "Нет данных кассира", tone: "neutral", hint };
  return { label: "Совпадает", tone: "success", hint };
}

export function movementsSummary(c: DayChecks): CheckSummary {
  const { loaded, data, error } = c.movements;
  if (!loaded) return { label: "Загружаем", tone: "neutral", loading: true };
  if (error) return { label: "Ошибка загрузки", tone: "danger", hint: error };
  if (!data) return null;
  if (running(data.job?.state)) return { label: "Сверяем", tone: "info" };
  if (data.job?.error || data.problem)
    return {
      label: "Нужна проверка",
      tone: "danger",
      hint: salesErrorText(data.job?.error) ?? data.problem ?? undefined,
    };
  if (!data.checkedAt) return { label: "Не загружены", tone: "neutral" };
  const hint = countRu(data.items.length, "операция", "операции", "операций");
  if (!data.items.length) return { label: "Операций нет", tone: "neutral" };
  if (!data.configured)
    return { label: "Не настроено", tone: "neutral", hint };
  if (data.rows.some((r) => r.state === "conflict"))
    return { label: "Требует сверки", tone: "danger", hint };
  if (data.review.length || data.rows.some((r) => r.state !== "matched"))
    return { label: "Нужна проверка", tone: "warning", hint };
  return { label: "Совпадает", tone: "success", hint };
}

export function financeSummary(c: DayChecks): CheckSummary {
  const { loaded, data, error } = c.finance;
  if (!loaded) return { label: "Загружаем", tone: "neutral", loading: true };
  if (error) return { label: "Ошибка загрузки", tone: "danger", hint: error };
  if (!data) return null;
  const last = data.runs[0];
  const hint = last ? formatDayMonthTime(last.created_at) ?? undefined : undefined;
  if (data.jobs.some((j) => j.state === "error"))
    return { label: "Ошибка", tone: "danger", hint };
  if (data.jobs.some((j) => j.state === "review"))
    return { label: "Проверить", tone: "warning", hint };
  if (data.jobs.some((j) => j.state === "running"))
    return { label: "Проводим", tone: "info", hint };
  if (data.jobs.some((j) => j.state === "pending"))
    return { label: "Ожидает", tone: "neutral", hint };
  if (!data.jobs.length) return { label: "Не проводилось", tone: "neutral" };
  return { label: "Проведено", tone: "success", hint };
}

/** Цвет текста итога в полосе «Кассы» — по тону его бейджа. */
export const toneText: Record<StatusTone, string> = {
  neutral: "text-muted-foreground",
  info: "text-brand",
  success: "text-emerald-700 dark:text-emerald-400",
  warning: "text-amber-700 dark:text-amber-400",
  danger: "text-destructive",
  accent: "text-violet-700 dark:text-violet-400",
};
