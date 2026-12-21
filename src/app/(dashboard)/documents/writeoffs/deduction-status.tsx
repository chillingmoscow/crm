"use client";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { WriteoffDeductionStatus } from "@/lib/stock/writeoff-deduction-status";
import { writeoffStamp } from "./writeoff-format";

/** «ноябрь 2026» по первому числу месяца. */
export function writeoffMonthName(month: string): string {
  const d = new Date(`${month.slice(0, 7)}-15T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return month.slice(0, 7);
  const name = new Intl.DateTimeFormat("ru-RU", {
    month: "long",
    timeZone: "UTC",
  }).format(d);
  return `${name} ${month.slice(0, 4)}`;
}

/** Где пересчитать месяц: ведомость «Зарплаты» на этом месяце. */
export const payrollMonthHref = (month: string) =>
  `/people/payroll?month=${month.slice(0, 7)}`;

const warningClass =
  "flex flex-col gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm sm:flex-row sm:items-center sm:justify-between";

/** Удержание за месяц посчитано, а списания с тех пор изменились: его нужно пересчитать. */
export function WriteoffDeductionLine({
  month,
  status,
  timezone,
  canOpenPayroll,
}: {
  month: string;
  status: Extract<WriteoffDeductionStatus, { state: "stale" }>;
  timezone: string;
  /** Ссылку на «Зарплату» видит только тот, кому она откроется. */
  canOpenPayroll: boolean;
}) {
  return (
    <div role="status" className={warningClass}>
      <p>
        Удержание за {writeoffMonthName(month)} посчитано{" "}
        {writeoffStamp(status.capturedAt, timezone)}, но списания с тех пор
        изменились.{" "}
        {status.unresolved > 0
          ? "Выберите, кто платит за оставшиеся акты, и пересчитайте месяц в «Зарплате»."
          : "Пересчитайте месяц в «Зарплате»."}
      </p>
      {canOpenPayroll && (
        <Button variant="outline" size="sm" className="shrink-0" asChild>
          <Link href={payrollMonthHref(month)}>Открыть «Зарплату»</Link>
        </Button>
      )}
    </div>
  );
}
