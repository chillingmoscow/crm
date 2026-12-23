import { PageFrame } from "@/components/shared/page-frame";
import { TablePageHeader } from "@/components/shared/table/table-page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * Заготовка списка «Финансов». Шапка — та же `TablePageHeader`, что у готовой
 * страницы, поэтому после загрузки ничего не сдвигается ни на широком экране,
 * ни на телефоне.
 */
export function FinanceListLoading({
  label,
  title,
  tools,
  primaryClassName,
  period = false,
  conditions = true,
}: {
  label: string;
  title: string;
  /** Сколько кнопок-значков в шапке; на телефоне помещаются три. */
  tools: number;
  /** Ширина главной кнопки: у части списков на телефоне она без подписи. */
  primaryClassName: string;
  period?: boolean;
  /** Есть ли на странице строка условий: даже пустая она держит отступ. */
  conditions?: boolean;
}) {
  return (
    <PageFrame role="status" aria-label={label} aria-busy className={conditions ? "space-y-8" : "space-y-4"}>
      <TablePageHeader
        title={title}
        // Место под счётчик: без него «Счета и кассы» на телефоне потом переносились бы.
        count="…"
        period={period ? <Skeleton className="h-9 w-[200px] rounded-lg" /> : undefined}
        actions={
          <div data-table-controls className="flex items-center gap-2">
            <div className="flex flex-wrap items-center justify-end gap-1.5 sm:gap-2">
              {Array.from({ length: tools }, (_, i) => (
                <Skeleton key={i} className={cn("size-8 sm:size-9", i > 2 && "max-sm:hidden")} />
              ))}
              <div data-table-primary>
                <Skeleton className={cn("h-9", primaryClassName)} />
              </div>
            </div>
          </div>
        }
      />
      <Skeleton className="h-80 rounded-lg" />
    </PageFrame>
  );
}
