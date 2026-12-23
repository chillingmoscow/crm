/* eslint-disable @next/next/no-img-element */
"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ProfilePageFrame } from "@/components/shared/page-frame";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import type { PayrollData } from "@/lib/payroll/types";
import { loadPayroll } from "../actions";
import { unwrapAction } from "@/lib/actions/result";
import { RefreshFailedNotice, useAutoRefresh } from "./auto-refresh";
import { StaffPaySheet } from "./staff-pay-sheet";
import { EmployeeDocuments } from "../../staff/[userId]/_components/employee-documents";
import { paletteChip } from "@/lib/palette";
import { personInitials } from "@/lib/format/initials";
import { avatarImageUrl } from "@/lib/people/avatar-thumb";

/**
 * Расчёт сотрудника в разделе «Зарплата». Это тот же расчётный лист, что во
 * вкладке «Оплата» карточки сотрудника: один экран на двух входах.
 */
export function EmployeePayrollPage({
  initial,
  employeeId,
  month,
}: {
  initial: PayrollData;
  employeeId: string;
  month: string;
}) {
  const [data, setData] = useState(initial);
  const router = useRouter();
  useEffect(() => setData(initial), [initial]);
  const current = `${(data.asOfDate ?? new Date().toISOString()).slice(0, 7)}-01`;
  // Нижняя граница — начало учёта, а без настроек (нет права на них) — первое
  // начисление сотрудника.
  const firstAccrual = data.accruals
    .filter((a) => a.employee_id === employeeId)
    .reduce<string | null>((min, a) => (!min || a.business_date < min ? a.business_date : min), null);
  const start = `${(data.settings?.starts_on ?? firstAccrual ?? month).slice(0, 7)}-01`;
  const minMonth = start < month ? start : month;
  const maxMonth = month > current ? month : current;
  const reload = useCallback(async () => {
    const next = unwrapAction(await loadPayroll());
    if (next.venueId !== initial.venueId) {
      router.replace("/people/payroll");
      throw new Error("Заведение изменилось. Откройте сотрудника в выбранном заведении");
    }
    setData(next);
  }, [initial.venueId, router]);
  const autoRefresh = useAutoRefresh(reload, 60000);
  const employee = data.employees.find((e) => e.id === employeeId);
  if (!employee)
    return <div className="p-6 text-sm text-muted-foreground">Расчёт сотрудника недоступен.</div>;
  return (
    <ProfilePageFrame>
      <Breadcrumbs
        items={[
          { label: "Люди" },
          { label: "Зарплата", href: `/people/payroll?month=${month.slice(0, 7)}` },
          { label: employee.name },
        ]}
      />
      <div className="flex w-full flex-wrap items-center gap-4">
        <span className={`grid size-14 shrink-0 place-items-center overflow-hidden rounded-full text-xl font-medium ${paletteChip(employee.department_color)}`}>
          {employee.avatar_url ? (
            <img src={avatarImageUrl(employee.avatar_url, 128)} alt="" className="size-full object-cover" />
          ) : (
            personInitials(employee.name)
          )}
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-[28px] font-bold leading-tight tracking-tight">{employee.name}</h1>
          <p className="mt-1 text-[13px] text-muted-foreground">{employee.role_name}</p>
        </div>
        {employee.local_user_id && (
          <Button asChild variant="outline">
            <Link href={`/people/staff/${employee.local_user_id}`}>
              Карточка сотрудника
              <ArrowUpRight />
            </Link>
          </Button>
        )}
      </div>
      {autoRefresh.failed && <RefreshFailedNotice {...autoRefresh} />}
      <StaffPaySheet
        key={employeeId}
        context="payroll"
        data={data}
        employee={employee}
        month={month}
        minMonth={minMonth}
        maxMonth={maxMonth}
        onMonth={(value) => router.replace(`/people/payroll/${employeeId}?month=${value.slice(0, 7)}`)}
        onChange={reload}
      />
      {/* У сотрудника без карточки (разовый из Quick Resto) документы — здесь. */}
      {!employee.local_user_id && data.permissions.includes("payroll.configure") && (
        <div className="w-full">
          <EmployeeDocuments target={{ employeeId: employee.id }} />
        </div>
      )}
    </ProfilePageFrame>
  );
}
