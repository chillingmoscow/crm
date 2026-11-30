import { PageFrame } from "@/components/shared/page-frame";
import { Skeleton } from "@/components/ui/skeleton";

/** Скелетон «Совпадений телефона»: заголовок со счётчиком и карточки пар. */
export default function GuestPhoneMatchesLoading() {
  return (
    <PageFrame aria-label="Загружаем пары гостей" aria-busy className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Skeleton className="h-10 w-64 max-w-full" />
        <Skeleton className="h-5 w-32" />
      </div>
      <Skeleton className="h-96 max-w-[1088px] rounded-[14px]" />
      <Skeleton className="h-96 max-w-[1088px] rounded-[14px]" />
    </PageFrame>
  );
}
