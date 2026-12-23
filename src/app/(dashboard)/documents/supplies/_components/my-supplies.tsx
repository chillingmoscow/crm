"use client";

import { useCallback, useRef, useState } from "react";
import { Plus } from "lucide-react";

import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { PageFrame } from "@/components/shared/page-frame";
import { MyActs } from "@/components/shared/stock-acts/my-acts";
import { TablePageHeader } from "@/components/shared/table";
import { Button } from "@/components/ui/button";
import { actionErrorMessage, unwrapAction, type ActionResult } from "@/lib/actions/result";
import type { StockActCard } from "@/lib/stock/acts/card";
import { ACT_SECTION } from "@/lib/stock/acts/form";
import type { SupplyFormOptions } from "@/lib/stock/acts/supply-form";
import { useCreateRequest } from "../../_components/stock-acts-section";
import type { ActsLoadState } from "../../_components/use-month-acts";
import { loadMyStockActs } from "../../writeoffs/acts-actions";
import { useSupplySheet } from "./supply-sheet";

export function AddSupplyButton({ onClick }: { onClick: () => void }) {
  return (
    <Button size="sm" onClick={onClick}>
      <Plus />
      <span className="sm:hidden">Добавить</span>
      <span className="hidden sm:inline">Добавить накладную</span>
    </Button>
  );
}

/** Раздел того, кто только вносит накладные: свои за 30 дней. Цены чужих закупок ему не видны. */
export function MySuppliesSection({
  venueId,
  timezone,
  initial,
  formOptions,
}: {
  venueId: string;
  timezone: string;
  initial: ActionResult<StockActCard[]>;
  formOptions?: SupplyFormOptions;
}) {
  const [acts, setActs] = useState<StockActCard[]>(initial.ok ? initial.data : []);
  const [state, setState] = useState<ActsLoadState>(
    initial.ok ? { kind: "ready" } : { kind: "error", message: initial.error },
  );
  // Ответ, который обогнал более новый запрос, отбрасывается.
  const request = useRef(0);
  const reload = useCallback(async () => {
    const own = ++request.current;
    setState((s) => (s.kind === "error" ? { kind: "loading" } : s));
    try {
      const next = unwrapAction(await loadMyStockActs(venueId, "supply"));
      if (own !== request.current) return;
      setActs(next);
      setState({ kind: "ready" });
    } catch (e) {
      if (own !== request.current) return;
      setState({ kind: "error", message: actionErrorMessage(e, "Не удалось загрузить накладные") });
    }
  }, [venueId]);
  const { openNew, openEdit, sheet } = useSupplySheet({ venueId, initialOptions: formOptions, onSaved: reload });
  useCreateRequest(true, openNew);
  const { title } = ACT_SECTION.supply;

  return (
    <PageFrame className="space-y-4">
      <Breadcrumbs items={[{ label: "Документы" }, { label: title }]} />
      <TablePageHeader title={title} actions={<AddSupplyButton onClick={openNew} />} />
      <section aria-labelledby="my-supplies-title" className="space-y-4">
        <h2 id="my-supplies-title" className="text-base font-semibold">
          Мои накладные за 30 дней
        </h2>
        <MyActs
          kind="supply"
          timezone={timezone}
          acts={acts}
          state={state}
          onRetryLoad={() => void reload()}
          onEdit={openEdit}
          onChanged={reload}
        />
      </section>
      {sheet}
    </PageFrame>
  );
}
