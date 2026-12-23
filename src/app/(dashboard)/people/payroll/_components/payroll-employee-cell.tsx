"use client";

import type { ComponentProps } from "react";
import { EmployeeIdentity } from "@/components/shared/employee-identity";

/** Сотрудник в таблицах и формах зарплаты; `tone` — цвет подразделения под инициалами. */
export function PayrollEmployeeCell(
  props: ComponentProps<typeof EmployeeIdentity> & { tone?: string | null },
) {
  return <EmployeeIdentity {...props} />;
}
