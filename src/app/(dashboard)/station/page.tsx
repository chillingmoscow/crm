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
import { homeLayout, type HomeRow, type HomeSpan } from "@/lib/workstation/home-layout";
import { stationDay, type StationDay } from "@/lib/workstation/station-day";

import { BlockError, HomeSectionSkeleton } from "../dashboard/_components/section";
import { KpiTileSkeleton } from "./_components/kpi-tile";
import { MetricsBlock } from "./_components/metrics-block";
import { PayoutsBlock } from "./_components/payouts-block";
import { ReservationsBlock } from "./_components/reservations-block";
import { ShiftBlock } from "./_components/shift-block";
import { StationHeader } from "./_components/station-header";
import { StationOfflineProvider } from "./_components/station-offline";
import { StationPulseProvider } from "./_components/station-pulse";
import { TasksBlock } from "./_components/tasks-block";
import { loadMetricsBlock, loadPayoutsBlock, loadReservationsBlock, loadShiftBlock, loadTasksBlock } from "./data";

export const metadata: Metadata = { title: "Главная" };

const LOAD_FAILED = "Не удалось загрузить блок";

/** Классы клеток сетки: плитки и колонки — по месту из `homeLayout`. */
type Place = { tile: string; column: string; error: string };

async function MetricsSection({ place }: { place: Place }) {
  return (
    <MetricsBlock
      initial={await actionResult(loadMetricsBlock, LOAD_FAILED)}
      tileClassName={place.tile}
      errorClassName={place.error}
    />
  );
}

async function ShiftSection({ place }: { place: Place }) {
  return (
    <ShiftBlock initial={await actionResult(loadShiftBlock, LOAD_FAILED)} tileClassName={place.tile} className={place.column} />
  );
}

async function ReservationsSection({ place }: { place: Place }) {
  return <ReservationsBlock initial={await actionResult(loadReservationsBlock, LOAD_FAILED)} className={place.column} />;
}

async function TasksSection({ place }: { place: Place }) {
  return <TasksBlock initial={await actionResult(loadTasksBlock, LOAD_FAILED)} className={place.column} />;
}

async function PayoutsSection({ place }: { place: Place }) {
  return <PayoutsBlock initial={await actionResult(loadPayoutsBlock, LOAD_FAILED)} className={place.column} />;
}

/**
 * Блоки главной: код блока → право, без которого блок не показывается (null —
 * хватает входа станции: данные отдаёт только сессия станции), серверная часть
 * (первая загрузка; дальше блок обновляется сам) и скелетон. Блок рисует свои
 * клетки сетки сам (плитки верхнего ряда и/или колонку) — Suspense не добавляет
 * обёртки, поэтому клетки и скелетоны встают прямо в сетку. Новый блок — одна
 * запись здесь и место в `homeLayout`.
 */
const BLOCKS: Record<
  HomeBlock,
  { permission: string | null; render: (place: Place) => ReactNode; skeleton: (place: Place) => ReactNode }
> = {
  metrics: {
    permission: null,
    render: (place) => <MetricsSection place={place} />,
    skeleton: (place) => (
      <>
        {["Оборот", "Чаевые", "Депозиты"].map((label) => (
          <KpiTileSkeleton key={label} label={label} className={place.tile} />
        ))}
      </>
    ),
  },
  shift: {
    permission: null,
    render: (place) => <ShiftSection place={place} />,
    skeleton: (place) => (
      <>
        <KpiTileSkeleton label="На смене" className={place.tile} />
        <HomeSectionSkeleton title={HOME_BLOCK_META.shift.title} rows={4} className={place.column} />
      </>
    ),
  },
  reservations: {
    permission: "crm.view_reservations",
    render: (place) => <ReservationsSection place={place} />,
    skeleton: (place) => (
      <HomeSectionSkeleton title={HOME_BLOCK_META.reservations.title} rows={4} avatar={false} className={place.column} />
    ),
  },
  tasks: {
    permission: "schedule.review",
    render: (place) => <TasksSection place={place} />,
    skeleton: (place) => (
      <HomeSectionSkeleton title={HOME_BLOCK_META.tasks.title} rows={4} avatar={false} className={place.column} />
    ),
  },
  payouts: {
    permission: "payroll.hand_out",
    render: (place) => <PayoutsSection place={place} />,
    skeleton: (place) => <HomeSectionSkeleton title={HOME_BLOCK_META.payouts.title} rows={3} className={place.column} />,
  },
};

// Классы целиком (Tailwind собирает их из исходников). Ряды задаются только на широком
// экране: там плитки встают в первый ряд, колонки — в свой; уже — плитки по две в ряд
// сверху, под ними столбиком колонки и «Выплаты» в заданном порядке.
const ROW: Record<HomeRow, string> = { 1: "lg:row-start-1", 2: "lg:row-start-2", 3: "lg:row-start-3" };
const SPAN: Record<HomeSpan | 9, string> = {
  3: "lg:col-span-3",
  4: "lg:col-span-4",
  6: "lg:col-span-6",
  9: "lg:col-span-9",
  12: "lg:col-span-12",
};
const WIDE = "col-span-2";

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
  const layout = homeLayout(visible);
  // Плитки на узком экране всегда первыми (`order-first`), колонки — следом в заданном
  // порядке; одна плитка — во всю ширину.
  const tile = layout.tiles
    ? `order-first ${layout.tiles.count === 1 ? WIDE : ""} ${ROW[layout.tiles.row]} ${SPAN[layout.tiles.span]}`
    : "";
  // Ошибка первой загрузки показателей — одна карточка на месте их трёх плиток
  // (рядом с «На смене» — 9 колонок из 12, без неё — весь ряд).
  const metricsError = layout.tiles
    ? `order-first ${WIDE} ${ROW[layout.tiles.row]} ${SPAN[layout.tiles.span === 3 ? 9 : 12]}`
    : "";
  const column = layout.columns ? `${WIDE} ${ROW[layout.columns.row]} ${SPAN[layout.columns.span]}` : "";
  const payouts = layout.payouts ? `${WIDE} ${ROW[layout.payouts]} ${SPAN[12]}` : "";
  const placeOf = (block: HomeBlock): Place => ({
    tile,
    error: metricsError,
    column: block === "payouts" ? payouts : column,
  });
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
          description="Блоки выбирает управляющий в карточке заведения, во вкладке «Станции»"
        />
      ) : (
        // Пульс заведения: блоки перечитываются сразу, как поменялись данные их раздела.
        <StationPulseProvider venueId={state.context.venueId}>
          {/* Без связи: плашка «Нет интернета — данные на HH:MM», блоки — из снимков. */}
          <StationOfflineProvider venueId={state.context.venueId} timeZone={day?.timezone}>
            {/* lg:mb-8 — место под строку «Наберите свой ПИН» в углу (`StationCorner`):
                на дне страницы она не закрывает низ карточек. */}
            <div className="grid grid-cols-2 gap-4 sm:gap-6 lg:mb-8 lg:grid-cols-12">
              {visible.map((block) => {
                const entry = BLOCKS[block];
                const place = placeOf(block);
                return (
                  <Suspense key={block} fallback={entry.skeleton(place)}>
                    {entry.render(place)}
                  </Suspense>
                );
              })}
            </div>
          </StationOfflineProvider>
        </StationPulseProvider>
      )}
    </PageFrame>
  );
}
