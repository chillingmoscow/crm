import { PageFrame } from "@/components/shared/page-frame";
import { Skeleton } from "@/components/ui/skeleton";

/** Скелетон «Кого вернуть»: заголовок, вкладки и таблица. */
export default function GuestWinBackLoading() {
  return (
    <PageFrame aria-label="Загружаем гостей" aria-busy className="flex flex-col gap-4">
      <Skeleton className="h-10 w-56 max-w-full" />
      <div className="flex gap-4">
        <Skeleton className="h-8 w-28" />
        <Skeleton className="h-8 w-28" />
        <Skeleton className="h-8 w-28" />
        <Skeleton className="h-8 w-24" />
      </div>
      <Skeleton className="h-80 rounded-lg" />
    </PageFrame>
  );
}
