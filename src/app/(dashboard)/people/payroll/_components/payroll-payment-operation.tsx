"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowUpRight, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDayMonth } from "@/lib/format/date";
import { docNumber } from "@/lib/format/number";
import { unwrapAction } from "@/lib/actions/result";
import type { AdeskSync } from "@/lib/payroll/types";
import { loadPayrollTransactionDetails, retryPayrollAdeskSync } from "../actions";

/** Подпись и значение одной строки в панели выплаты. */
export function DetailRow({ label, children, strong = false }: { label: string; children: React.ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2.5">
      <dt className={strong ? "font-medium" : "text-muted-foreground"}>{label}</dt>
      <dd className={`text-right tabular-nums ${strong ? "font-semibold" : "font-medium"}`}>{children}</dd>
    </div>
  );
}

export function DetailSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-1 text-xs font-medium text-muted-foreground">{title}</h3>
      <dl className="divide-y border-y text-sm">{children}</dl>
    </section>
  );
}

const ADESK_MAX_ATTEMPTS = 10;
function AdeskStatus({
  sync,
  posted,
  canRetry,
}: {
  sync: AdeskSync | undefined;
  posted: boolean;
  canRetry: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [retried, setRetried] = useState(false);
  // Historical payouts came from Glide and are already in Adesk; tips are not mirrored.
  if (!sync) return null;
  const waiting = retried || ["pending", "sending"].includes(sync.state);
  const stopped =
    sync.state === "review" ||
    (sync.state === "error" && sync.attempts >= ADESK_MAX_ATTEMPTS);
  const text = waiting
    ? "Ждёт отправки"
    : sync.state === "synced"
      ? posted
        ? `Отправлена · ${docNumber(sync.adesk_id)}`
        : "Удалена из Adesk"
      : sync.state === "review"
        ? "Нужна проверка"
        : stopped
          ? "Не отправлена"
          : "Не отправлена, повторим автоматически";
  return (
    <div className="py-2.5">
      <div className="flex items-baseline justify-between gap-4">
        <dt className="text-muted-foreground">Adesk</dt>
        <dd className="text-right font-medium">{text}</dd>
      </div>
      {!waiting && sync.state !== "synced" && sync.last_error && (
        <p className="mt-1 text-xs text-muted-foreground">{sync.last_error}</p>
      )}
      {!waiting && stopped && canRetry && (
        <Button
          variant="outline"
          size="sm"
          className="mt-2"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              unwrapAction(await retryPayrollAdeskSync(sync.payment_id));
              setRetried(true);
              toast.success("Выплата снова отправится в Adesk в течение минуты");
            } catch (e) {
              toast.error(e instanceof Error ? e.message : "Не удалось повторить отправку");
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy && <Loader2 className="mr-2 size-3.5 animate-spin" />}
          Отправить снова
        </Button>
      )}
    </div>
  );
}

type OperationDetails = Extract<
  Awaited<ReturnType<typeof loadPayrollTransactionDetails>>,
  { ok: true }
>["data"];

/** Финансовая операция выплаты: счёт, статья, номер транзакции. */
export function usePaymentOperation(transactionId: string | null) {
  const [loaded, setLoaded] = useState<{ id: string; details: OperationDetails | null; error: string } | null>(null);
  useEffect(() => {
    let active = true;
    if (transactionId)
      loadPayrollTransactionDetails(transactionId)
        .then(unwrapAction)
        .then((details) => {
          if (active) setLoaded({ id: transactionId, details, error: "" });
        })
        .catch((e) => {
          if (active)
            setLoaded({
              id: transactionId,
              details: null,
              error: e instanceof Error ? e.message : "Не удалось загрузить выплату",
            });
        });
    return () => {
      active = false;
    };
  }, [transactionId]);
  // Реквизиты другой операции не показываем, пока грузятся новые.
  const current = loaded && loaded.id === transactionId ? loaded : null;
  return { details: current?.details ?? null, error: current?.error ?? "" };
}

/** Блок «Операция» выплаты вместе с состоянием отправки в Adesk. */
export function PaymentOperation({
  details,
  error,
  transactionId,
  posted,
  sync,
  canRetry,
  timeZone,
}: {
  details: OperationDetails | null;
  error: string;
  transactionId: string | null;
  posted: boolean;
  sync: AdeskSync | undefined;
  canRetry: boolean;
  timeZone: string;
}) {
  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!details && transactionId)
    return (
      <div role="status" aria-label="Загружаем реквизиты">
        <Skeleton className="mb-1 h-4 w-20" />
        <div className="divide-y border-y">
          {["w-16", "w-28", "w-32", "w-20"].map((width, i) => (
            <div key={i} className="flex h-10 items-center justify-between gap-4">
              <Skeleton className="h-4 w-16" />
              <Skeleton className={`h-4 ${width}`} />
            </div>
          ))}
        </div>
      </div>
    );
  if (!details && !sync) return null;
  return (
    <DetailSection title="Операция">
      {details && (
        <>
          <DetailRow label="Дата">
            {formatDayMonth(details.date, undefined, timeZone)}
          </DetailRow>
          <DetailRow label="Счёт">{details.bankName}</DetailRow>
          <DetailRow label="Статья">{details.categoryName}</DetailRow>
          <DetailRow label="Транзакция">
            <Link
              href={`/finance/transactions?id=${details.id}`}
              className="inline-flex items-center gap-1 text-brand hover:underline"
            >
              {docNumber(details.public_id)}
              <ArrowUpRight className="size-3.5" />
            </Link>
          </DetailRow>
        </>
      )}
      <AdeskStatus sync={sync} posted={posted} canRetry={canRetry} />
    </DetailSection>
  );
}
