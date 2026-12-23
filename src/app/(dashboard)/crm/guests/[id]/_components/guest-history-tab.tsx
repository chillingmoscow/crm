"use client";
import { useState, type ReactNode } from "react";
import { ChevronRight, History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { DrawerAvatar, DrawerTimeline, DrawerTimelineItem } from "@/components/ui/drawer-blocks";
import { ExpandPanel } from "@/components/shared/overview-toggle";
import { cn } from "@/lib/utils";
import { guestFields, guestHistoryActions, type GuestData, type GuestHistory } from "@/lib/guests/types";
import { useRenderTimeZone } from "@/components/shared/local-date-time";
import { formatDayMonthTime } from "@/lib/format/date";
import { showValue } from "../../_components/guest-ui";

/** Основания, которые ставит сама карточка: в ленте их не повторяем. */
const SYSTEM_REASONS = new Set(["Изменено в карточке гостя", "Создание карточки гостя"]);

/** Поля, которые поменялись в записи истории. */
export function changedFields(h: GuestHistory): string[] {
  if (!h.before_data) return [];
  return Object.keys({ ...h.before_data, ...h.after_data }).filter(
    (k) =>
      JSON.stringify(h.before_data?.[k as keyof GuestData]) !==
      JSON.stringify(h.after_data?.[k as keyof GuestData]),
  );
}

function Changes({ children, count }: { children: ReactNode; count: number }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1 text-[13px]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 text-muted-foreground transition-colors duration-200 hover:text-foreground"
      >
        <ChevronRight className={cn("motion-chevron size-3.5", open && "rotate-90")} />
        {count === 1 ? "Что изменилось" : `Что изменилось · ${count}`}
      </button>
      <ExpandPanel open={open}>{children}</ExpandPanel>
    </div>
  );
}

export function GuestHistoryTab({
  history,
  more,
  loadingMore,
  onMore,
}: {
  history: GuestHistory[];
  more: boolean;
  loadingMore: boolean;
  onMore: () => void;
}) {
  // Вкладку открывают и по ссылке: первый рендер — в том же поясе, что на сервере.
  const timeZone = useRenderTimeZone();
  if (!history.length)
    return <EmptyState icon={History} title="Истории пока нет" description="Здесь появятся изменения карточки гостя" />;
  return (
    <section className="flex flex-col gap-4 rounded-[14px] border bg-card p-5">
      <DrawerTimeline>
        {history.map((h, index) => {
          const fields = changedFields(h);
          return (
            <DrawerTimelineItem
              key={h.id}
              last={index === history.length - 1}
              avatar={<DrawerAvatar name={h.actor_name} />}
              title={guestHistoryActions[h.action] ?? "Карточка обновлена"}
              meta={`${h.actor_name} · ${formatDayMonthTime(h.created_at, new Date(), timeZone)}`}
            >
              {h.reason && !SYSTEM_REASONS.has(h.reason) && <p className="text-muted-foreground">{h.reason}</p>}
              {fields.length > 0 && (
                <Changes count={fields.length}>
                  <dl className="mt-2 flex flex-col gap-1.5 rounded-lg bg-muted/50 p-3">
                    {fields.map((k) => (
                      <div key={k} className="grid gap-x-3 sm:grid-cols-[160px_minmax(0,1fr)]">
                        <dt className="text-muted-foreground">{guestFields[k] ?? "Сведения"}</dt>
                        <dd className="min-w-0 break-words">
                          {k === "photoPath" ? (
                            "Фотография изменена"
                          ) : (
                            <>
                              <span className="text-muted-foreground line-through decoration-muted-foreground/40">
                                {showValue(h.before_data?.[k as keyof GuestData])}
                              </span>
                              <span aria-hidden className="mx-1.5 text-muted-foreground">→</span>
                              <span className="sr-only">стало</span>
                              {showValue(h.after_data?.[k as keyof GuestData])}
                            </>
                          )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </Changes>
              )}
            </DrawerTimelineItem>
          );
        })}
      </DrawerTimeline>
      {more && (
        <Button variant="outline" className="self-center" disabled={loadingMore} onClick={onMore}>
          {loadingMore ? "Загружаем…" : "Показать ранее"}
        </Button>
      )}
    </section>
  );
}
