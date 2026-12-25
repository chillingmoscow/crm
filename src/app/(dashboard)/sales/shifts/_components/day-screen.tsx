"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Pencil } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  ProfileTabsList,
  Tabs,
  TabsContent,
  TabsTrigger,
} from "@/components/ui/tabs";
import { StatusBadge } from "@/components/ui/status-badge";
import { CardBody } from "@/components/shared/card-layout";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { ProfileHeader } from "@/components/shared/profile-header";
import { unwrapAction } from "@/lib/actions/result";
import { effectiveMetrics, type SalesDay, type SalesEvent } from "@/lib/sales/types";
import { weekdayLabel } from "@/lib/sales/format";
import { salesErrorText } from "@/lib/sales/errors";
import { formatDayMonth, formatDayMonthTime } from "@/lib/format/date";
import { PayrollDayPanel } from "@/app/(dashboard)/people/payroll/_components/payroll-context";
import { salesDayNeighbors, salesHistory } from "../actions";
import { AdjustDrawer } from "./day-adjust-drawer";
import { CheckAllButton, DayCash } from "./day-cash";
import { useDayChecks } from "./day-checks";
import { DayExclusions } from "./day-exclusions";
import { DayHistory } from "./day-history";
import { DayMetrics, DayMetricsAside } from "./day-metrics";
import { salesDayStatus, salesStatuses } from "./sales-status-badge";

/** Вкладки экрана смены. Старые ссылки `?tab=comments` открывают «Показатели». */
export const DAY_TABS = ["values", "cash", "employees", "history"];

type Neighbors = {
  current: SalesDay | null;
  previous: SalesDay | null;
  next: SalesDay | null;
  lastWeek: SalesDay | null;
};

/**
 * Экран смены во всю колонку: показатели только для чтения (правка — панелью
 * «Исправить показатели»), касса, команда и одна лента истории — вкладками.
 * Стрелки у заголовка переходят к соседним сменам, в том числе через границу
 * месяца.
 */
export function DayScreen({
  day,
  tab,
  timezone,
  canAdjust,
  canViewPayroll,
  canExclude,
  onBack,
  onSaved,
  onNavigate,
}: {
  day: SalesDay;
  tab: string;
  timezone: string;
  canAdjust: boolean;
  /** «Выходы в графике» открываются только с правом просмотра зарплаты. */
  canViewPayroll: boolean;
  /** Исключать позиции чеков из оплаты труда: исправление смен и проверка зарплаты. */
  canExclude: boolean;
  onBack: () => void;
  /** Новая версия смены: после исправления или фонового обновления. */
  onSaved: (d: SalesDay) => void;
  onNavigate: (d: SalesDay, tab: string) => void;
}) {
  const [activeTab, setActiveTab] = useState(DAY_TABS.includes(tab) ? tab : "values");
  const [events, setEvents] = useState<SalesEvent[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [neighbors, setNeighbors] = useState<Neighbors | null>(null);
  const [neighborsFailed, setNeighborsFailed] = useState(false);
  const [editing, setEditing] = useState<"metrics" | "note" | null>(null);
  /** Растёт после исключения или возврата: история перечитывается. */
  const [exclusionsChanged, setExclusionsChanged] = useState(0);
  const screen = useRef<HTMLElement>(null);
  const checks = useDayChecks(day.venue_id, day.business_date);

  // Экран открывается сверху, как новая страница.
  useEffect(() => {
    window.scrollTo({ top: 0 });
    screen.current?.focus({ preventScroll: true });
  }, []);

  // История грузится сразу: последние изменения видны в сводке. После
  // исправления (новая версия смены) — перечитывается.
  useEffect(() => {
    let live = true;
    salesHistory(day.id)
      .then(unwrapAction)
      .then((v) => {
        if (live) {
          setEvents(v);
          setHistoryError(null);
        }
      })
      .catch(() => {
        if (live) setHistoryError("Не удалось загрузить историю. Откройте вкладку ещё раз");
      });
    return () => {
      live = false;
    };
  }, [day.id, day.version, exclusionsChanged]);

  // Соседние смены и свежая версия этой: открытый экран живёт долго, а
  // смена обновляется из Quick Resto, и правка со старой версией откажет.
  const dayRef = useRef(day);
  dayRef.current = day;
  const refresh = async () => {
    const v = unwrapAction(await salesDayNeighbors(day.business_date));
    setNeighbors(v);
    setNeighborsFailed(false);
    const fresh = v.current;
    if (fresh && fresh.id === dayRef.current.id && fresh.version !== dayRef.current.version)
      onSaved(fresh);
  };
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    refreshRef.current().catch(() => {
      setNeighbors({ current: null, previous: null, next: null, lastWeek: null });
      setNeighborsFailed(true);
    });
  }, [day.business_date]);
  const startEditing = (focus: "metrics" | "note") => {
    setEditing(focus);
    void refreshRef.current().catch(() => undefined);
  };

  const status = salesDayStatus(day);
  const adjusted = Object.keys(day.overrides).length > 0;
  const synced = day.synced_at
    ? `обновлено ${formatDayMonthTime(day.synced_at, new Date(), timezone)}`
    : "ещё не обновлялась";
  const weekday = weekdayLabel(day.business_date);
  const syncError = salesErrorText(day.sync_error);
  const title = `Смена ${formatDayMonth(day.business_date) ?? ""}`;

  const go = (target: SalesDay | null | undefined) => {
    if (target && !editing) onNavigate(target, activeTab);
  };
  const arrows = (
    <>
      <Button
        variant="outline"
        size="icon"
        className="size-8"
        aria-label="Предыдущая смена"
        data-tip={
          neighborsFailed
            ? "Не удалось загрузить соседние смены"
            : !neighbors
              ? undefined
              : neighbors.previous
                ? `Смена ${formatDayMonth(neighbors.previous.business_date)}`
                : "Раньше смен нет"
        }
        disabled={!neighbors?.previous}
        onClick={() => go(neighbors?.previous)}
      >
        <ChevronLeft className="size-4" />
      </Button>
      <Button
        variant="outline"
        size="icon"
        className="size-8"
        aria-label="Следующая смена"
        data-tip={
          neighborsFailed
            ? "Не удалось загрузить соседние смены"
            : !neighbors
              ? undefined
              : neighbors.next
                ? `Смена ${formatDayMonth(neighbors.next.business_date)}`
                : "Позже смен нет"
        }
        disabled={!neighbors?.next}
        onClick={() => go(neighbors?.next)}
      >
        <ChevronRight className="size-4" />
      </Button>
    </>
  );

  // Действие шапки — по открытой вкладке (DS «Кнопки вкладки — в шапке»).
  const actions =
    activeTab === "values" && canAdjust ? (
      <Button variant="outline" onClick={() => startEditing("metrics")}>
        <Pencil className="size-4" />
        Исправить показатели
      </Button>
    ) : activeTab === "cash" ? (
      <CheckAllButton checks={checks} />
    ) : activeTab === "employees" && canViewPayroll ? (
      <Button variant="outline" asChild>
        <Link href={`/schedule/attendance?date=${day.business_date}`}>Выходы в графике</Link>
      </Button>
    ) : null;

  const aside =
    activeTab === "values" ? (
      <DayMetricsAside
        checks={checks}
        events={events}
        eventsError={historyError}
        timezone={timezone}
        onOpenCash={() => setActiveTab("cash")}
        onOpenHistory={() => setActiveTab("history")}
      />
    ) : undefined;

  return (
    <section
      ref={screen}
      tabIndex={-1}
      aria-label={title}
      data-card-layout="sidebar"
      className="w-full space-y-6 outline-none"
    >
      <Breadcrumbs
        items={[
          { label: "Продажи" },
          {
            label: "Смены",
            href: "/sales/shifts",
            onClick: (event) => {
              event.preventDefault();
              if (!editing) onBack();
            },
          },
          { label: title },
        ]}
      />
      <CardBody aside={aside}>
        <ProfileHeader
          name={title}
          wrapName
          titleAccessory={arrows}
          actions={actions ?? undefined}
          avatar={
            <div
              aria-hidden
              className="flex size-14 items-center justify-center rounded-[14px] bg-muted text-muted-foreground"
            >
              <CalendarDays className="size-7" />
            </div>
          }
        >
          <span className="text-sm text-muted-foreground">
            {weekday.charAt(0).toUpperCase()}
            {weekday.slice(1)} · {synced}
          </span>
          <StatusBadge tone={salesStatuses[status].tone}>
            {salesStatuses[status].label}
          </StatusBadge>
          {adjusted && (
            <StatusBadge tone={salesStatuses.adjusted.tone}>
              {salesStatuses.adjusted.label}
            </StatusBadge>
          )}
        </ProfileHeader>
        {syncError && (
          <p
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
          >
            {syncError}. Показаны последние сохранённые значения
          </p>
        )}
        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
          <ProfileTabsList aria-label="Разделы смены">
            <TabsTrigger value="values">Показатели</TabsTrigger>
            <TabsTrigger value="cash">Касса</TabsTrigger>
            <TabsTrigger value="employees">Команда</TabsTrigger>
            <TabsTrigger value="history">История</TabsTrigger>
          </ProfileTabsList>
          <TabsContent value="values">
            <DayMetrics
              day={day}
              lastWeek={neighbors ? neighbors.lastWeek : undefined}
              events={events}
              timezone={timezone}
              canAdjust={canAdjust}
              onEditNote={() => startEditing("note")}
              exclusions={
                <DayExclusions
                  dayId={day.id}
                  canExclude={canExclude}
                  onChanged={() => setExclusionsChanged((n) => n + 1)}
                />
              }
            />
          </TabsContent>
          <TabsContent value="cash">
            <DayCash checks={checks} venueId={day.venue_id} timezone={timezone} />
          </TabsContent>
          <TabsContent value="employees">
            <PayrollDayPanel
              date={day.business_date}
              turnover={effectiveMetrics(day).turnover}
            />
          </TabsContent>
          <TabsContent value="history">
            <DayHistory
              venueId={day.venue_id}
              date={day.business_date}
              timezone={timezone}
              events={events}
              eventsError={historyError}
            />
          </TabsContent>
        </Tabs>
      </CardBody>
      {canAdjust && (
        <AdjustDrawer
          day={day}
          open={editing !== null}
          focus={editing ?? "metrics"}
          onOpenChange={(open) => !open && setEditing(null)}
          onSaved={(d) => {
            toast.success("Исправления сохранены");
            onSaved(d);
            void refreshRef.current().catch(() => undefined);
          }}
        />
      )}
    </section>
  );
}
