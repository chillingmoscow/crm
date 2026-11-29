import { CardBody, CardLayoutFrame } from "@/components/shared/card-layout";
import { readCardAsideHidden } from "@/components/shared/card-layout-server";
import { Skeleton } from "@/components/ui/skeleton";
import { StaffCardLoadingHeader } from "./_components/staff-card-loading-header";

/**
 * Скелетон карточки сотрудника в той же раскладке, что и карточка (проба,
 * `card-layout.tsx`): шапка, вкладки и секции слева, панель справа. Шапка
 * стоит ровно там, где будет настоящая, — сюда перелетает аватар из списка.
 */
export default async function StaffCardLoading() {
  return (
    <CardLayoutFrame aria-label="Загружаем карточку сотрудника" aria-busy>
      <CardBody
        initialHidden={await readCardAsideHidden()}
        aside={
          <>
            <Skeleton className="h-36 rounded-[14px]" />
            <Skeleton className="h-44 rounded-[14px]" />
            <Skeleton className="h-28 rounded-[14px]" />
          </>
        }
      >
        <StaffCardLoadingHeader />
        <div className="flex gap-6 border-b pb-3">
          <Skeleton className="h-5 w-20" />
          <Skeleton className="h-5 w-20" />
          <Skeleton className="h-5 w-16" />
          <Skeleton className="hidden h-5 w-16 sm:block" />
        </div>
        <div className="flex flex-col gap-5">
          <Skeleton className="h-64 rounded-[14px]" />
          <Skeleton className="h-48 rounded-[14px]" />
          <Skeleton className="h-40 rounded-[14px]" />
        </div>
      </CardBody>
    </CardLayoutFrame>
  );
}
