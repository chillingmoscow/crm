import { PageFrame } from "@/components/shared/page-frame";
import { Skeleton } from "@/components/ui/skeleton";

export default function GeneralSettingsLoading() {
  return (
    <PageFrame className="flex flex-col gap-6" role="status" aria-busy aria-label="Загружаем настройки">
      <Skeleton className="h-10 w-64 max-w-full" />
      <Skeleton className="h-44 rounded-[14px]" />
      <Skeleton className="h-28 rounded-[14px]" />
    </PageFrame>
  );
}
