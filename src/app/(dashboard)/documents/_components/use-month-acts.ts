"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { unwrapAction, type ActionResult } from "@/lib/actions/result";
import type { ActKind } from "@/lib/stock/acts/form";
import { STOCK_ACTS_CHANGED_EVENT, type PendingActs } from "@/lib/stock/acts/pending";
import { loadPendingStockActs, loadStockActsMonth, type StockActsMonth } from "../writeoffs/acts-actions";

export type ActsLoadState = { kind: "ready" } | { kind: "loading" } | { kind: "error"; message: string };
export type InitialMonthActs = { month: string; result: ActionResult<StockActsMonth> } | null;

/**
 * Акты Sheerly за выбранный месяц и сколько их ждёт проведения всего. Первый ответ — с
 * сервера, дальше перечитывает серверное действие (CLAUDE.md, «Запись адреса…»). Ответ,
 * который обогнал более новый запрос, отбрасывается: месяц листают быстрее, чем он грузится.
 */
export function useMonthActs({
  venueId,
  kind,
  month,
  enabled,
  canPost,
  initial,
  initialPending,
}: {
  venueId: string;
  kind: ActKind;
  /** Первое число месяца. */
  month: string;
  /** Нет права оформлять и проводить — актов не читаем. */
  enabled: boolean;
  canPost: boolean;
  initial: InitialMonthActs;
  initialPending: PendingActs | null;
}) {
  const [data, setData] = useState<{ month: string } & StockActsMonth>(() =>
    initial?.result.ok ? { month: initial.month, ...initial.result.data } : { month: "", me: "", acts: [] },
  );
  const [state, setState] = useState<ActsLoadState>(() =>
    !enabled || initial?.result.ok
      ? { kind: "ready" }
      : initial && !initial.result.ok
        ? { kind: "error", message: initial.result.error }
        : { kind: "loading" },
  );
  const [pending, setPending] = useState<PendingActs | null>(initialPending);
  const request = useRef(0);

  const reload = useCallback(async () => {
    if (!enabled) return;
    const own = ++request.current;
    setState((s) => (s.kind === "error" ? { kind: "loading" } : s));
    const [acts, waiting] = await Promise.allSettled([
      loadStockActsMonth(venueId, kind, month.slice(0, 7)).then(unwrapAction),
      canPost ? loadPendingStockActs(venueId, kind).then(unwrapAction) : null,
    ]);
    if (own !== request.current) return;
    if (waiting.status === "fulfilled") {
      setPending(waiting.value);
      // Бейдж меню — то же число: пусть перечитает его сразу, а не при возврате на вкладку.
      if (canPost) window.dispatchEvent(new Event(STOCK_ACTS_CHANGED_EVENT));
    }
    if (acts.status === "rejected") {
      setState({
        kind: "error",
        message: acts.reason instanceof Error ? acts.reason.message : "Не удалось загрузить акты",
      });
      return;
    }
    setData({ month, ...acts.value });
    setState({ kind: "ready" });
  }, [venueId, kind, month, enabled, canPost]);

  // Месяц, присланный сервером, уже на экране; остальные читаются при переходе на них.
  const loaded = data.month === month;
  useEffect(() => {
    if (!enabled || loaded) return;
    setState({ kind: "loading" });
    void reload();
  }, [enabled, loaded, reload]);

  return {
    me: data.me || null,
    acts: loaded ? data.acts : [],
    // Месяц сменили, а ответа ещё нет: это загрузка, а не «актов нет».
    state: loaded || !enabled || state.kind === "error" ? state : ({ kind: "loading" } as const),
    pending: canPost ? pending : null,
    reload,
  };
}
