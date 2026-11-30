import { AsideSkeleton } from "@/components/shared/card-aside";
import { ProfilePageFrame } from "@/components/shared/page-frame";
import { Skeleton } from "@/components/ui/skeleton";

/** Скелетон страницы гостя: фото и имя, вкладки, секции «Профиля» и сводка. */
export default function GuestCardLoading() {
  return (
    <ProfilePageFrame aside={<AsideSkeleton />} aria-label="Загружаем гостя" aria-busy>
      <div className="flex min-w-0 items-center gap-4">
        <Skeleton className="size-14 shrink-0 rounded-full" />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <Skeleton className="h-8 w-56 max-w-full" />
          <Skeleton className="h-5 w-72 max-w-full" />
        </div>
      </div>
      <div className="flex gap-6 border-b pb-3">
        <Skeleton className="h-5 w-16" />
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-5 w-16" />
        <Skeleton className="h-5 w-16" />
      </div>
      <div className="flex flex-col gap-5">
        <Skeleton className="h-80 rounded-[14px]" />
        <Skeleton className="h-36 rounded-[14px]" />
      </div>
    </ProfilePageFrame>
  );
}
