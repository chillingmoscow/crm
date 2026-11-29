import { CardBody, CardLayoutFrame } from "@/components/shared/card-layout";
import { readCardAsideHidden } from "@/components/shared/card-layout-server";
import { Skeleton } from "@/components/ui/skeleton";

/** Скелетон карточки заведения в раскладке с боковой панелью (проба). */
export default async function OrgVenuesVenueidLoading() {
  return (
    <CardLayoutFrame aria-label="Загружаем заведение" aria-busy>
      <CardBody
        initialHidden={await readCardAsideHidden()}
        aside={
          <>
            <Skeleton className="h-28 rounded-[14px]" />
            <Skeleton className="h-36 rounded-[14px]" />
            <Skeleton className="h-28 rounded-[14px]" />
          </>
        }
      >
        <div className="flex min-w-0 items-center gap-4">
          <Skeleton className="size-14 shrink-0 rounded-[14px]" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton className="h-8 w-56 max-w-full" />
            <Skeleton className="h-5 w-40 max-w-full" />
          </div>
        </div>
        <div className="flex gap-6 border-b pb-3">
          <Skeleton className="h-5 w-20" />
          <Skeleton className="h-5 w-20" />
          <Skeleton className="h-5 w-16" />
        </div>
        <div className="flex flex-col gap-5">
          <Skeleton className="h-64 rounded-[14px]" />
          <Skeleton className="h-40 rounded-[14px]" />
        </div>
      </CardBody>
    </CardLayoutFrame>
  );
}
