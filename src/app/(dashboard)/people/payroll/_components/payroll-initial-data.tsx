"use client";
import { useState } from "react";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { Skeleton } from "@/components/ui/skeleton";
import { SettingsRow } from "@/components/shared/settings-list";
import type { PayrollData } from "@/lib/payroll/types";
import { DateRangeFilter } from "@/components/shared/date-range-filter";
import { loadPayroll } from "../actions";
import { unwrapAction } from "@/lib/actions/result";
import { LegacyPayments } from "./legacy-payments";

export function PayrollInitialData({ venueId }: { venueId: string }) {
  const [data, setData] = useState<PayrollData | null>(null);
  const [month, setMonth] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const reload = async () => {
    setLoading(true);
    try {
      const next = unwrapAction(await loadPayroll());
      if (next.venueId !== venueId)
        throw new Error("Выберите это заведение в переключателе");
      if (!next.permissions.includes("payroll.view"))
        throw new Error("Для сверки выплат нужен доступ к зарплате команды");
      setData(next);
      setMonth(
        (previous) => previous || next.settings?.starts_on || "2026-09-01",
      );
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось загрузить выплаты");
    } finally {
      setLoading(false);
    }
  };
  const [open, setOpen] = useState(false);
  return (
    <>
      <SettingsRow
        title="Выплаты до начала учёта"
        value="Разовая сверка: подтверждённые выплаты попадут в ведомость и в финансы"
        action="Открыть"
        onAction={() => {
          setOpen(true);
          // Выплаты читаются при первом открытии.
          if (!data && !loading) void reload();
        }}
      />
      <EditDrawer
        open={open}
        onOpenChange={setOpen}
        title="Выплаты до начала учёта"
        description="Выплаты, сделанные до начала работы в Sheerly. Выберите счёт и статью расхода, затем подтвердите записи."
      >
          {error && <p className="text-sm text-muted-foreground">{error}</p>}
          {loading && !data && (
            <div role="status" aria-label="Загружаем выплаты" className="space-y-4">
              <Skeleton className="h-9 w-44 rounded-lg" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-12 w-full" />)}
            </div>
          )}
          {data && month && (
            <>
              <DateRangeFilter
                monthOnly
                ariaLabel="Месяц прежних выплат"
                value={{ start: new Date(`${month}T12:00:00`), end: null }}
                presetLabel={null}
                onChange={(value) => {
                  if (value.start)
                    setMonth(
                      `${value.start.getFullYear()}-${String(value.start.getMonth() + 1).padStart(2, "0")}-01`,
                    );
                }}
              />
              <LegacyPayments data={data} month={month} onChange={reload} />
              {!data.legacyPayments.some(
                (p) => p.month === month && p.state === "review",
              ) && (
                <p className="text-sm text-muted-foreground">
                  За выбранный месяц нет выплат, требующих сверки
                </p>
              )}
            </>
          )}
      </EditDrawer>
    </>
  );
}
