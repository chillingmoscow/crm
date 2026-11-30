import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { LayoutDashboard } from "lucide-react";

import { PageFrame } from "@/components/shared/page-frame";
import { EmptyState } from "@/components/ui/empty-state";
import { actionResult } from "@/lib/actions/result";
import { formatWeekdayDayMonth } from "@/lib/format/date";
import { asLooseDb } from "@/lib/supabase/loose";
import { createClient, getCachedPermissionChecker, getCachedWorkstationState } from "@/lib/supabase/server";
import { enabledHomeBlocks, HOME_BLOCK_META, type HomeBlock } from "@/lib/workstation/home-blocks";
import { homeGridSpans, type GridSpan } from "@/lib/workstation/home-layout";
import { stationDay, type StationDay } from "@/lib/workstation/station-day";

import { BlockError, HomeSectionSkeleton } from "../dashboard/_components/section";
import { MetricsBlock } from "./_components/metrics-block";
import { PayoutsBlock } from "./_components/payouts-block";
import { ReservationsBlock } from "./_components/reservations-block";
import { ShiftBlock } from "./_components/shift-block";
import { StationHeader } from "./_components/station-header";
import { TasksBlock } from "./_components/tasks-block";
import { loadMetricsBlock, loadPayoutsBlock, loadReservationsBlock, loadShiftBlock, loadTasksBlock } from "./data";

export const metadata: Metadata = { title: "Главная" };

const LOAD_FAILED = "Не удалось загрузить блок";

async function MetricsSection() {
  return <MetricsBlock initial={await actionResult(loadMetricsBlock, LOAD_FAILED)} />;
}

async function ShiftSection() {
  return <ShiftBlock initial={await actionResult(loadShiftBlock, LOAD_FAILED)} />;
}

async function ReservationsSection() {
  return <ReservationsBlock initial={await actionResult(loadReservationsBlock, LOAD_FAILED)} />;
}

async function TasksSection() {
  return <TasksBlock initial={await actionResult(loadTasksBlock, LOAD_FAILED)} />;
}

async function PayoutsSection() {
  return <PayoutsBlock initial={await actionResult(loadPayoutsBlock, LOAD_FAILED)} />;
}

/**
 * Блоки главной: код блока → право, без которого блок не показывается (null —
 * хватает входа станции: данные отдаёт только сессия станции), и серверная
 * часть (первая загрузка; дальше блок обновляется сам). Новый блок — одна
 * запись здесь (`avatar` — скелетон со строками-людьми).
 */
const BLOCKS: Record<HomeBlock, { permission: string | null; rows: number; avatar?: boolean; render: () => ReactNode }> = {
  metrics: { permission: null, rows: 3, render: () => <MetricsSection /> },
  shift: { permission: null, rows: 4, avatar: true, render: () => <ShiftSection /> },
  reservations: { permission: "crm.view_reservations", rows: 4, render: () => <ReservationsSection /> },
  tasks: { permission: "schedule.review", rows: 4, render: () => <TasksSection /> },
  payouts: { permission: "payroll.hand_out", rows: 3, avatar: true, render: () => <PayoutsSection /> },
};

const SPAN: Record<GridSpan, string> = {
  5: "lg:col-span-5",
  6: "lg:col-span-6",
  7: "lg:col-span-7",
  12: "lg:col-span-12",
};

/** Включённые блоки заведения ([] или сбой чтения — порядок по умолчанию, все включены). */
async function loadEnabledBlocks(): Promise<HomeBlock[]> {
  const supabase = asLooseDb(await createClient());
  const { data, error } = await supabase.rpc("station_home_blocks", {});
  // Сбой чтения настройки — намеренно не ошибка страницы: пустая станция посреди смены
  // хуже, чем выключенный управляющим блок на экране. Утечки нет: каждый блок читает
  // данные своей функцией с проверкой сессии станции и прав. Сбой пишем в серверный лог.
  if (error) console.error("[station] home blocks:", error.message);
  return enabledHomeBlocks(error ? null : data);
}

/**
 * «Главная» рабочей станции — панель смены из блоков, которые заведение
 * включило в карточке заведения, в заданном порядке. Только в сессии станции;
 * обычный вход уходит на свою главную.
 */
export default async function StationHomePage() {
  const state = await getCachedWorkstationState();
  // Обычный вход — на свою главную. Сбой проверки входа станции (`error`) —
  // не повод решать за человека: показываем ошибку с повтором.
  if (state.kind === "none") redirect("/dashboard");
  if (state.kind === "error")
    return (
      <PageFrame>
        <BlockError what="главную станции" />
      </PageFrame>
    );

  const [can, blocks, day] = await Promise.all([
    getCachedPermissionChecker(),
    loadEnabledBlocks(),
    stationDay().catch((error: unknown): StationDay | null => {
      console.error("[station] day:", error);
      return null;
    }),
  ]);
  const visible = blocks.filter((b) => {
    const entry = BLOCKS[b];
    return entry && (entry.permission === null || can(entry.permission));
  });
  const spans = homeGridSpans(visible);
  const date = day ? (formatWeekdayDayMonth(day.businessDate) ?? day.businessDate) : null;

  return (
    <PageFrame className="flex flex-col gap-6">
      <StationHeader
        date={date ?? "сегодня"}
        venueName={state.context.venueName}
        dayStartHour={day?.dayStartHour ?? null}
        canCreateReservation={can("crm.manage_reservations")}
      />
      {visible.length === 0 ? (
        <EmptyState
          icon={LayoutDashboard}
          title="На главной пока нет блоков"
          description="Блоки выбирает управляющий в карточке заведения, во вкладке «Рабочие станции»"
        />
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-12">
          {visible.map((block, i) => {
            const entry = BLOCKS[block];
            return (
              <div key={block} className={`min-w-0 ${SPAN[spans[i]]}`}>
                <Suspense
                  fallback={<HomeSectionSkeleton title={HOME_BLOCK_META[block].title} rows={entry.rows} avatar={entry.avatar ?? false} />}
                >
                  {entry.render()}
                </Suspense>
              </div>
            );
          })}
        </div>
      )}
    </PageFrame>
  );
}
