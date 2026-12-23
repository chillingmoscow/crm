"use client";

import { PersonAvatar } from "@/components/people/person-avatar";
import { countRu } from "@/lib/format/plural";
import { useMemo, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import {
  PayrollTable,
  type PayrollTableFilters,
} from "@/app/(dashboard)/people/payroll/_components/payroll-table";
import { statementRows } from "@/lib/payroll/calculate";
import type { PayrollData } from "@/lib/payroll/types";
import { formatAmount } from "@/lib/format/amount";
import { emptyColumns } from "@/lib/payroll/overview-view";
import { officialExpectedNote } from "@/lib/payroll/official";
import { Money } from "@/components/shared/money";
import { PayrollEmployeeCell } from "@/app/(dashboard)/people/payroll/_components/payroll-employee-cell";

type Row = ReturnType<typeof statementRows>[number];
const labels = {
  employee: "Сотрудник",
  shifts: "Смены",
  earned: "Начислено",
  bonuses: "Премии",
  deductions: "Удержания",
  opening: "Перенос в этот месяц",
  paid: "Выплачено",
  transferredOut: "Перенесено далее",
  officialExpected: "Официальная часть",
  remaining: "К выплате",
  tips: "Чаевые",
};
/** Без официальной части за месяц столбца нет совсем, даже в выборе столбцов. */
const labelsWithoutOfficial: Record<string, string> = Object.fromEntries(
  Object.entries(labels).filter(([id]) => id !== "officialExpected"),
);
const numericAll = Object.keys(labels).filter((id) => id !== "employee");
const numericWithoutOfficial = numericAll.filter((id) => id !== "officialExpected");
const hidden = ["opening", "transferredOut", "tips"];
/** Скрываются, когда за месяц ни у кого нет суммы: место достаётся имени. */
const hidesWhenEmpty = ["bonuses", "deductions", "paid"];
const searchText = (row: Row) =>
  `${row.employee.name} ${row.employee.role_name}`;
/** Число столбца для сортировки и итога; официальная часть — ожидаемая сумма. */
const cellValue = (row: Row, id: string) =>
  id === "officialExpected"
    ? (row.officialExpected?.amount ?? 0)
    : Number(row[id as keyof Omit<Row, "employee" | "officialExpected">]);

export function PayrollLedger({
  data,
  month,
  rows,
  monthRows,
  query,
  onQuery,
  onEmployee,
  actions,
  filters,
  onExport,
  exporting = false,
  rowMenu,
}: {
  data: PayrollData;
  month: string;
  rows: Row[];
  /** Все строки месяца без фильтра по должности: по ним решаем, какие столбцы пусты. */
  monthRows: Row[];
  query: string;
  onQuery: (query: string) => void;
  onEmployee: (row: Row) => void;
  actions: ReactNode;
  onExport: () => void;
  exporting?: boolean;
  filters: PayrollTableFilters;
  /** Действия с сотрудником по правому клику на строке. */
  rowMenu?: (row: Row) => ReactNode;
}) {
  const hasOfficial = rows.some((row) => row.officialExpected);
  const visibleLabels: Record<string, string> = hasOfficial ? labels : labelsWithoutOfficial;
  const numeric = hasOfficial ? numericAll : numericWithoutOfficial;
  const columns = useMemo<ColumnDef<Row>[]>(
    () =>
      Object.entries(visibleLabels).map(([id, label]) => ({
        id,
        header: label,
        // Длинный заголовок целиком, со стрелкой сортировки: иначе при
        // обычной ширине «Официальная часть» обрезается до «Официальная…».
        ...(id === "officialExpected"
          ? { minSize: label.length * 8 + 32 }
          : id === "employee" ? { minSize: 200 } : {}),
        accessorFn: (row) =>
          id === "employee" ? row.employee.name : cellValue(row, id),
        cell: ({ row }) => {
          const record = row.original;
          if (id === "employee")
            return (
              <PayrollEmployeeCell name={record.employee.name} role={record.employee.role_name} avatarUrl={record.employee.avatar_url} tone={record.employee.department_color} href={`/people/payroll/${record.employee.id}?month=${month.slice(0, 7)}`} />
            );
          const pending = data.legacyPayments.some(
            (p) =>
              p.employee_id === record.employee.id &&
              p.month === month &&
              p.state === "review",
          );
          if (["paid", "remaining"].includes(id) && pending)
            return (
              <span
                className="text-muted-foreground"
                data-tip="Сумма появится после сверки прежних выплат"
              >
                —
              </span>
            );
          if (id === "officialExpected") {
            const official = record.officialExpected;
            // Месяц увольнения: сумма неизвестна и в «К выплате» не вычтена.
            if (official && official.amount === null)
              return <span className="text-muted-foreground">уточняется</span>;
            return (
              <span data-tip={official ? officialExpectedNote(official, month) : undefined}>
                <Money value={-(official?.amount ?? 0)} signed />
              </span>
            );
          }
          const value = cellValue(record, id);
          if (id === "shifts") return formatAmount(value, 0);
          // Премии со знаком «+», удержания хранятся положительными и
          // показываются со знаком «−»; ноль серый, без цвета.
          if (id === "bonuses") return <Money value={value} signed />;
          if (id === "deductions") return <Money value={-value} signed />;
          return (
            <Money
              value={value}
              className={
                id === "earned" || id === "remaining"
                  ? "font-semibold"
                  : undefined
              }
            />
          );
        },
      })),
    [data.legacyPayments, month, visibleLabels],
  );
  // «Выплачено» с прочерком «ещё не сверено» — не ноль, такой столбец остаётся.
  const paidUnknown = data.legacyPayments.some((p) => p.month === month && p.state === "review");
  const empty = emptyColumns(
    monthRows,
    paidUnknown ? hidesWhenEmpty.filter((id) => id !== "paid") : hidesWhenEmpty,
    cellValue,
  );
  return (
    <PayrollTable
      // Ключ сохранённых настроек столбцов: остался от прежнего названия
      // экрана, менять нельзя — у всех сбросятся порядок и ширина столбцов.
      id={`payroll.concept.statement.${data.venueId}`}
      label="Ведомость"
      rows={rows}
      columns={columns}
      labels={visibleLabels}
      numeric={numeric}
      searchText={searchText}
      onRow={onEmployee}
      rowMenu={rowMenu}
      mobileRow={(row) => {
        const review = data.legacyPayments.some(
          (p) => p.employee_id === row.employee.id && p.month === month && p.state === "review",
        );
        return {
          media: <PersonAvatar src={row.employee.avatar_url} name={row.employee.name} tone={row.employee.department_color} />,
          title: row.employee.name,
          // Главное в ведомости — сколько ещё выплатить; начислено — рядом, второй линией.
          value: review ? (
            <span className="text-muted-foreground">на сверке</span>
          ) : (
            <Money value={cellValue(row, "remaining")} />
          ),
          meta: [
            row.employee.role_name,
            countRu(cellValue(row, "shifts"), "смена", "смены", "смен"),
            // Пока ничего не выплачено, «начислено» повторяет сумму справа; «на сверке» суммы справа нет.
            !review && cellValue(row, "earned") === cellValue(row, "remaining") ? null : (
              <span key="earned">начислено <Money value={cellValue(row, "earned")} /></span>
            ),
          ],
        };
      }}
      actions={actions}
      defaultSort="earned"
      defaultSortDesc
      hiddenColumns={hidden}
      emptyColumns={empty}
      toolbarTargetId="payroll-workspace-controls"
      externalSearch={{ value: query, onChange: onQuery }}
      filters={filters}
      exportAction={{ label: "Экспорт ведомости", onClick: onExport, loading: exporting }}
      totals={(visible) => {
        // Сумма по столбцу неизвестна, если хоть у одной строки в нём прочерк.
        const unknown = (id: string) =>
          visible.some(
            (record) =>
              ["paid", "remaining"].includes(id) &&
              data.legacyPayments.some(
                (p) =>
                  p.employee_id === record.employee.id &&
                  p.month === month &&
                  p.state === "review",
              ),
          );
        return Object.fromEntries(
          numeric.map((id) => [
            id,
            unknown(id) ? (
              <span className="text-muted-foreground">—</span>
            ) : (
              totalCell(
                id,
                visible.reduce((sum, record) => sum + cellValue(record, id), 0),
              )
            ),
          ]),
        );
      }}
    />
  );
}

/** Итог столбца в том же виде, что и ячейки: смены числом, деньги через Money. */
function totalCell(id: string, value: number) {
  if (id === "shifts") return formatAmount(value, 0);
  if (id === "bonuses") return <Money value={value} signed />;
  if (id === "deductions") return <Money value={-value} signed />;
  if (id === "officialExpected") return <Money value={-value} signed />;
  return <Money value={value} />;
}
