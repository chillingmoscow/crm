import { PageFrame } from "@/components/shared/page-frame";
import { Skeleton } from "@/components/ui/skeleton";

/** Скелетон по форме страницы: заголовок с кнопкой, подзаголовок, карточки актов. */
export default function Loading() {
  return (
    <PageFrame className="space-y-6" role="status" aria-label="Загружаем приготовления" aria-busy>
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-10 w-48" />
        <Skeleton className="h-9 w-28" />
      </div>
      <div className="space-y-4">
        <Skeleton className="h-5 w-44" />
        <Skeleton className="h-36 rounded-lg" />
        <Skeleton className="h-36 rounded-lg" />
      </div>
    </PageFrame>
  );
}
