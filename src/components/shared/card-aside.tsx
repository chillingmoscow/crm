"use client";

import type { ComponentProps, ReactNode } from "react";
import { EntityAuditTab } from "@/components/audit/entity-audit-tab";
import { Skeleton } from "@/components/ui/skeleton";
import type { AuditEvent } from "@/lib/audit/list";
import { SummaryAction, SummaryCard } from "./card-layout";
import { EntityInfoList } from "./entity-info-popover";

/**
 * Общие блоки боковой панели карточки (`ProfilePageFrame aside`).
 *
 * - `AsideEvents` — три последних события журнала и «Весь журнал»;
 * - `AsideInfo` — «О …»: ID и даты, раньше жили в кнопке «i» в шапке;
 *   `children` — строки над ними (например, откуда пришёл гость).
 *
 * Порядок в панели: своё для сущности (цифры, связи) → события → «О …».
 */
export function AsideEvents({
  entityType,
  entityId,
  events,
  failed = false,
  onOpenAll,
}: {
  entityType: string;
  entityId: string;
  /** `null` — ещё грузятся. */
  events: AuditEvent[] | null;
  failed?: boolean;
  /** Открыть вкладку журнала; без неё ссылки нет. */
  onOpenAll?: () => void;
}) {
  return (
    <SummaryCard
      title="Последние события"
      action={onOpenAll ? <SummaryAction onClick={onOpenAll}>Весь журнал</SummaryAction> : undefined}
    >
      {events ? (
        events.length ? (
          <EntityAuditTab
            mode="entity"
            entityType={entityType}
            entityId={entityId}
            canView
            filterable={false}
            initialEvents={events.slice(0, 3)}
            initialHasMore={false}
          />
        ) : (
          <p className="text-[13px] text-muted-foreground">Событий пока нет</p>
        )
      ) : failed ? (
        <p className="text-[13px] text-destructive">Не удалось загрузить события</p>
      ) : (
        <Skeleton className="h-24 w-full rounded-md" />
      )}
    </SummaryCard>
  );
}

export function AsideInfo({
  title,
  children,
  ...props
}: { title: string; children?: ReactNode } & ComponentProps<typeof EntityInfoList>) {
  return (
    <SummaryCard title={title}>
      {children}
      <EntityInfoList {...props} />
    </SummaryCard>
  );
}

/** Скелетон панели для `loading.tsx` карточки — та же раскладка, без прыжка шапки. */
export function AsideSkeleton() {
  return (
    <>
      <Skeleton className="h-32 rounded-[14px]" />
      <Skeleton className="h-28 rounded-[14px]" />
    </>
  );
}
