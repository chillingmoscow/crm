"use client";

import { useEffect, useState } from "react";
import { unwrapAction } from "@/lib/actions/result";
import {
  loadTransactionHistory,
  type TransactionHistoryData,
} from "@/lib/finance/transaction-history";
import { EntityAuditTab } from "./entity-audit-tab";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export function TransactionHistory({
  transactionId,
}: {
  transactionId: string;
}) {
  const [result, setResult] = useState<TransactionHistoryData | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setResult(null);
    setError("");
    loadTransactionHistory(transactionId)
      .then(unwrapAction)
      .then((data) => {
        if (active) setResult(data);
      })
      .catch((e) => {
        if (active)
          setError(
            e instanceof Error ? e.message : "Не удалось загрузить историю",
          );
      });
    return () => {
      active = false;
    };
  }, [transactionId, attempt]);
  if (error)
    return (
      <div className="space-y-2 text-sm">
        <p className="text-destructive">{error}</p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setAttempt((n) => n + 1)}
        >
          Повторить
        </Button>
      </div>
    );
  if (!result)
    return (
      <div role="status" aria-busy="true" aria-label="Загружаем историю" className="flex flex-col gap-2">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-16 rounded-[14px]" />
        <Skeleton className="h-16 rounded-[14px]" />
      </div>
    );
  if (!result.canView)
    return (
      <p className="text-sm text-muted-foreground">
        Для просмотра истории нужно право «Видеть журнал аудита».
      </p>
    );
  if (!result.events.length)
    return (
      <p className="py-3 text-sm text-muted-foreground">
        Изменений пока нет
      </p>
    );
  return (
    <EntityAuditTab
      mode="entity"
      entityType="transaction"
      entityId={transactionId}
      canView
      initialEvents={result.events}
      initialHasMore={result.hasMore}
      exactTime
      timeZone={result.timeZone}
      filterable={false}
    />
  );
}
