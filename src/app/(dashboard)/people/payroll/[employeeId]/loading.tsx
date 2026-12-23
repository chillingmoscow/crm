import { ProfilePageFrame } from "@/components/shared/page-frame";
import { Skeleton } from "@/components/ui/skeleton";

/** Скелетон расчёта сотрудника: крошки, шапка с аватаром, месяц и блоки листа. */
export default function EmployeePayrollLoading() {
  return (
    <ProfilePageFrame aria-label="Загружаем расчёт сотрудника" aria-busy>
      <Skeleton className="h-5 w-48 max-w-full" />
      <div className="flex w-full items-center gap-4">
        <Skeleton className="size-14 shrink-0 rounded-full" />
        <div className="min-w-0 flex-1 space-y-2">
          <Skeleton className="h-8 w-56 max-w-full" />
          <Skeleton className="h-4 w-32" />
        </div>
      </div>
      <Skeleton className="h-9 w-44 rounded-lg" />
      <div className="flex w-full flex-col gap-5">
        <Skeleton className="h-28 rounded-[14px]" />
        <Skeleton className="h-64 rounded-[14px]" />
        <Skeleton className="h-48 rounded-[14px]" />
      </div>
    </ProfilePageFrame>
  );
}
