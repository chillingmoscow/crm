import { Suspense } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { loadPayroll } from "../actions";
import { unwrapAction } from "@/lib/actions/result";
import { validDate } from "@/lib/sales/time";
import { EmployeePayrollPage } from "../_components/employee-payroll-page";
import { PayrollNoAccess } from "../_components/payroll-no-access";
import { EmployeePayrollLoading } from "../_components/employee-payroll-loading";
import { createClient, getCachedActiveVenueId, getCachedPermissionChecker } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Зарплата сотрудника" };

/**
 * Расчёт сотрудника с карточкой — вкладка «Оплата» этой карточки: один экран,
 * а не два одинаковых. Здесь остаются разовые из Quick Resto (у них карточки
 * нет) и те, кому карточка не открыта правами.
 *
 * Перенаправление решается до первого байта ответа, поэтому у маршрута нет
 * своего `loading.tsx`, а список «Зарплаты» с его скелетоном лежит в группе
 * `(list)`: иначе страница уже отрисована, перенаправление доделывает браузер,
 * и роутер Next 15 падает на нём с React #310. Скелетон расчёта — `Suspense` ниже.
 */
export default async function EmployeeSalaryPage({
  params,
  searchParams,
}: {
  params: Promise<{ employeeId: string }>;
  searchParams: Promise<{ month?: string; tab?: string }>;
}) {
  const [{ employeeId }, query] = await Promise.all([params, searchParams]);
  const pickedMonth =
    query.month && /^\d{4}-\d{2}$/.test(query.month) && validDate(`${query.month}-01`)
      ? query.month
      : null;
  const cardUserId = await staffCardUserId(employeeId);
  if (cardUserId)
    redirect(
      `/people/staff/${cardUserId}?tab=pay&from=payroll${pickedMonth ? `&month=${pickedMonth}` : ""}`,
    );
  const can = await getCachedPermissionChecker();
  if (!can("payroll.view") && !can("payroll.view_own")) return <PayrollNoAccess />;
  return (
    <Suspense fallback={<EmployeePayrollLoading />}>
      <EmployeeSalary employeeId={employeeId} pickedMonth={pickedMonth} />
    </Suspense>
  );
}

async function EmployeeSalary({
  employeeId,
  pickedMonth,
}: {
  employeeId: string;
  pickedMonth: string | null;
}) {
  const data = await loadPayroll().then(unwrapAction);
  // The loader applies venue and own-salary access rules before this lookup.
  if (!data.employees.some((e) => e.id === employeeId)) notFound();
  const month =
    pickedMonth
      ? `${pickedMonth}-01`
      : // Без ?month — текущий месяц заведения, как в списке «Зарплаты»,
        // а не месяц начала учёта.
        `${(data.asOfDate ?? new Date().toISOString()).slice(0, 7)}-01`;
  return (
    <EmployeePayrollPage initial={data} employeeId={employeeId} month={month}/>
  );
}

/**
 * Чья карточка откроется вместо расчёта; null — карточки нет или она закрыта:
 * те же права, что проверяет её страница, и сотрудник состоит в заведении
 * (работает или уволен) — иначе карточка сама отправит в список сотрудников.
 * Строку зарплаты отдаёт RLS: чужую (`payroll.view`) или только свою.
 */
async function staffCardUserId(employeeId: string): Promise<string | null> {
  const [can, venueId] = await Promise.all([getCachedPermissionChecker(), getCachedActiveVenueId()]);
  if (!venueId || !can("people.view_staff") || !can("people.view_staff_details")) return null;
  const supabase = await createClient();
  // Таблиц зарплаты нет в сгенерированных типах базы.
  const { data: employee } = await (supabase as unknown as SupabaseClient)
    .from("payroll_employees")
    .select("local_user_id")
    .eq("id", employeeId)
    .eq("venue_id", venueId)
    .maybeSingle<{ local_user_id: string | null }>();
  if (!employee?.local_user_id) return null;
  const { data: membership } = await supabase
    .from("user_venue_roles")
    .select("id")
    .eq("user_id", employee.local_user_id)
    .eq("venue_id", venueId)
    .in("status", ["active", "fired"])
    .limit(1)
    .maybeSingle();
  return membership ? employee.local_user_id : null;
}
