"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { PackageMinus } from "lucide-react";

import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { PageFrame } from "@/components/shared/page-frame";
import { TablePageHeader } from "@/components/shared/table";
import { MyActs } from "@/components/shared/stock-acts/my-acts";
import { useStockActSheet } from "@/components/shared/stock-acts/act-sheet";
import { Button } from "@/components/ui/button";
import { unwrapAction } from "@/lib/actions/result";
import type { ActFormSetup } from "@/lib/stock/acts/form";
import type { StockActCard } from "@/lib/stock/acts/card";
import { loadMyStockActs } from "../../documents/writeoffs/acts-actions";

type ListState = { kind: "ready" } | { kind: "loading" } | { kind: "error"; message: string };

export function StockActsClient({
  venueId,
  initialActs,
  initialError,
  setup,
  openOnLoad,
}: {
  venueId: string;
  initialActs: StockActCard[] | null;
  initialError: string | null;
  setup?: ActFormSetup;
  /** Пришли кнопкой «Списать» с главной (`?new=1`): форма открывается сразу. */
  openOnLoad: boolean;
}) {
  const [acts, setActs] = useState<StockActCard[]>(initialActs ?? []);
  const [state, setState] = useState<ListState>(
    initialError ? { kind: "error", message: initialError } : { kind: "ready" },
  );
  // После действия список перечитывается серверным действием (CLAUDE.md, «Запись адреса…»).
  const reload = useCallback(async () => {
    setState((s) => (s.kind === "error" ? { kind: "loading" } : s));
    try {
      setActs(unwrapAction(await loadMyStockActs(venueId)));
      setState({ kind: "ready" });
    } catch (e) {
      setState({ kind: "error", message: e instanceof Error ? e.message : "Не удалось загрузить акты" });
    }
  }, [venueId]);
  const { openNew, openEdit, sheet } = useStockActSheet({ venueId, initialSetup: setup, onSaved: reload });

  // `?new=1` чистится один раз при открытии страницы, до любых действий.
  const opened = useRef(false);
  useEffect(() => {
    if (!openOnLoad || opened.current) return;
    opened.current = true;
    window.history.replaceState(null, "", window.location.pathname);
    openNew();
  }, [openOnLoad, openNew]);

  return (
    <PageFrame className="space-y-6">
      <Breadcrumbs items={[{ label: "Списания и приготовления" }]} />
      <TablePageHeader
        title="Списания и приготовления"
        actions={
          <Button size="sm" onClick={openNew}>
            <PackageMinus />
            Списать
          </Button>
        }
      />
      <section aria-labelledby="my-acts-title" className="space-y-4">
        <h2 id="my-acts-title" className="text-base font-semibold">
          Мои акты за 30 дней
        </h2>
        <MyActs acts={acts} state={state} onRetryLoad={() => void reload()} onEdit={openEdit} onChanged={reload} />
      </section>
      {sheet}
    </PageFrame>
  );
}
