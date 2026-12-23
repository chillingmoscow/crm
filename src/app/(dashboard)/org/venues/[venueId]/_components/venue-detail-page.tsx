"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Building2, RotateCcw, ArchiveRestore } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { ProfileTabsList, Tabs, TabsContent, TabsTrigger } from "@/components/ui/tabs";
import { EntityAuditTab } from "@/components/audit/entity-audit-tab";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import {
  CardBody,
  CardLayoutFrame,
  SummaryAction,
  SummaryCard,
  SummaryRow,
} from "@/components/shared/card-layout";
import { EntityInfoList } from "@/components/shared/entity-info-popover";
import { ProfileHeader } from "@/components/shared/profile-header";
import { SaveBarScope } from "@/components/shared/save-bar";
import type { AuditEvent } from "@/lib/audit/list";
import { venueTypeLabel } from "@/lib/org/venue-labels";
import type { WorkingHours, WorkingHoursDay } from "@/types/database";
import { countRu } from "@/lib/format/plural";
import { PayrollSettings } from "@/app/(dashboard)/people/payroll/_components/payroll-settings";
import { restoreVenue, type VenueArchiveImpact } from "../../actions";
import { RecountThresholdsSection } from "./recount-thresholds-section";
import { StockSettingsTab } from "./stock-settings-tab";
import { StockActsSettings } from "./stock-acts-settings";
import { ProcessingSettings } from "./processing-settings";
import { VenueDangerZone } from "./venue-danger-zone";
import { VenueTablesTab, type VenueHallRow, type VenueTableRow } from "./venue-tables-tab";
import { VenueMainSections } from "./venue-main-sections";
import { WorkstationsTab } from "./workstations-tab";
import type { WorkstationRow } from "../workstation-read";
import type { HomeBlockSetting } from "@/lib/workstation/home-blocks";

export type VenueDetail = {
  id: string;
  name: string;
  type: string;
  address: string | null;
  phone: string | null;
  currency: string;
  timezone: string;
  working_hours: WorkingHours | null;
  comment: string | null;
  default_legal_entity_id: string | null;
  inventory_recount_threshold_sum: number | null;
  inventory_recount_threshold_percent: number | null;
  archived_at: string | null;
  created_at: string;
};

/** Вкладки, на которые можно сослаться через `?tab=`. */
export type VenueTab = "main" | "tables" | "payroll" | "inventory" | "workstations" | "audit";
type TabKey = VenueTab | "danger";

export function VenueDetailPage({
  venue,
  initialTab,
  importedFromQuickResto,
  legalEntities,
  canManage,
  canManageTables,
  isOwner,
  canViewAudit,
  canViewStockRules,
  canConfigurePayroll,
  workstations,
  halls,
  tables,
  archiveImpact,
  initialAuditEvents,
  initialAuditHasMore,
}: {
  venue: VenueDetail;
  initialTab?: VenueTab;
  importedFromQuickResto: boolean;
  legalEntities: { id: string; name: string }[];
  /** Право правки заведения (org.manage_venues). */
  canManage: boolean;
  /** Столы и залы — право в этом заведении, а не в активном. */
  canManageTables: boolean;
  /** Архив, восстановление и удаление — только владелец аккаунта. */
  isOwner: boolean;
  canViewAudit: boolean;
  canViewStockRules: boolean;
  /** «Оплата труда» — по праву настройки зарплаты, а не продаж. */
  canConfigurePayroll: boolean;
  /** Список станций; null — вкладка недоступна (нет права в этом заведении). */
  workstations: { rows: WorkstationRow[] | null; homeBlocks: HomeBlockSetting[] | null; checkInSound: boolean | null } | null;
  halls: VenueHallRow[];
  tables: VenueTableRow[];
  archiveImpact: VenueArchiveImpact;
  initialAuditEvents: AuditEvent[];
  initialAuditHasMore: boolean;
}) {
  const router = useRouter();
  const isArchived = !!venue.archived_at;
  const available: Record<TabKey, boolean> = {
    main: true,
    tables: canManageTables && !isArchived,
    payroll: canConfigurePayroll && !isArchived,
    inventory: canViewStockRules && !isArchived,
    workstations: workstations !== null && !isArchived,
    audit: canViewAudit,
    danger: isOwner && !isArchived,
  };
  const [tab, setTab] = useState<TabKey>(
    initialTab && available[initialTab] ? initialTab : "main",
  );
  // Вкладки с правкой на месте после первого открытия остаются
  // смонтированными: несохранённые правки не пропадают при переключении,
  // а полоса сохранения видна на любой вкладке (DS «SaveBar»).
  const [visited, setVisited] = useState<Set<TabKey>>(() => new Set([tab]));
  const openTab = (next: TabKey) => {
    setTab(next);
    setVisited((prev) => (prev.has(next) ? prev : new Set(prev).add(next)));
  };

  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoring, startRestore] = useTransition();

  const readOnly = !canManage || isArchived;
  const lockMessage = isArchived
    ? "Заведение в архиве. Восстановите его, чтобы менять настройки"
    : !canManage
      ? "Менять заведение могут те, кто управляет заведениями"
      : null;

  const context = [venueTypeLabel(venue.type), venue.address].filter(Boolean).join(" · ");

  const restore = () => {
    setRestoreError(null);
    startRestore(async () => {
      const { error } = await restoreVenue(venue.id);
      if (error) {
        setRestoreError(error);
        return;
      }
      setRestoreOpen(false);
      toast.success(`Заведение «${venue.name}» восстановлено`);
      router.refresh();
    });
  };

  const kept = (key: TabKey) => visited.has(key);

  // ── Боковая панель ───────
  const today = todayHours(venue.working_hours, venue.timezone);
  // Архивные столы в сводку не входят — как и в списке столов по умолчанию.
  const liveTables = tables.filter((table) => !table.archived);
  const seats = liveTables.reduce((sum, table) => sum + table.maxGuests, 0);
  const aside = (
    <>
      <SummaryCard title={`Сегодня, ${today.weekday}`}>
        <p className="text-[22px] font-semibold leading-tight tabular-nums">
          {today.hours ?? "Выходной"}
        </p>
        <p className="text-xs text-muted-foreground">
          {today.hours ? "Часы работы по графику заведения" : "По графику заведение сегодня закрыто"}
        </p>
      </SummaryCard>
      {available.tables && (
        <SummaryCard
          title="Залы и столы"
          action={<SummaryAction onClick={() => openTab("tables")}>Открыть</SummaryAction>}
        >
          {liveTables.length ? (
            <dl className="flex flex-col gap-2">
              <SummaryRow label="Залы">{halls.length}</SummaryRow>
              <SummaryRow label="Столы">{liveTables.length}</SummaryRow>
              <SummaryRow label="Вместимость">{`до ${seats} гостей`}</SummaryRow>
            </dl>
          ) : (
            <p className="text-[13px] text-muted-foreground">
              {halls.length
                ? `${countRu(halls.length, "зал", "зала", "залов")}, столов пока нет`
                : "Залов и столов пока нет"}
            </p>
          )}
        </SummaryCard>
      )}
      {canViewAudit && (
        <SummaryCard
          title="Последние события"
          action={<SummaryAction onClick={() => openTab("audit")}>Весь журнал</SummaryAction>}
        >
          {initialAuditEvents.length ? (
            <EntityAuditTab
              mode="entity"
              entityType="venue"
              entityId={venue.id}
              canView
              filterable={false}
              initialEvents={initialAuditEvents.slice(0, 3)}
              initialHasMore={false}
            />
          ) : (
            <p className="text-[13px] text-muted-foreground">Событий пока нет</p>
          )}
        </SummaryCard>
      )}
      <SummaryCard title="О заведении">
        <EntityInfoList
          id={venue.id}
          createdLabel="Создано"
          createdAt={venue.created_at}
          createdByName={null}
          updatedAt={null}
          updatedByName={null}
        />
      </SummaryCard>
    </>
  );

  return (
    <div className="flex flex-1 flex-col">
      <Breadcrumbs
        items={[
          { label: "Организация" },
          { label: "Заведения", href: "/org/venues" },
          { label: venue.name },
        ]}
      />

      <CardLayoutFrame>
        <SaveBarScope>
        <CardBody aside={aside}>
          <ProfileHeader
            name={venue.name}
            wrapName
            avatar={
              <div
                aria-hidden
                className="flex size-14 items-center justify-center rounded-[14px] bg-muted text-muted-foreground"
              >
                <Building2 className="size-7" />
              </div>
            }
            actions={
              isArchived && isOwner ? (
                <Button variant="outline" size="sm" onClick={() => setRestoreOpen(true)}>
                  <RotateCcw className="size-4" />
                  Восстановить
                </Button>
              ) : undefined
            }
          >
            {context ? <span className="text-sm text-muted-foreground">{context}</span> : null}
            {isArchived ? <StatusBadge tone="neutral">В архиве</StatusBadge> : null}
            {importedFromQuickResto ? (
              <StatusBadge tone="neutral" tip="Заведение пришло из Quick Resto">
                Quick Resto
              </StatusBadge>
            ) : null}
          </ProfileHeader>

          <Tabs value={tab} onValueChange={(v) => openTab(v as TabKey)}>
            {/* Семь вкладок: отступы уже обычных, чтобы ряд поместился рядом с
                боковой панелью на экране 1440. На узком экране ряд листается. */}
            <ProfileTabsList className="[&>button]:px-3">
              <TabsTrigger value="main">Основное</TabsTrigger>
              {available.tables && <TabsTrigger value="tables">Столы</TabsTrigger>}
              {available.payroll && <TabsTrigger value="payroll">Оплата труда</TabsTrigger>}
              {available.inventory && <TabsTrigger value="inventory">Инвентаризация</TabsTrigger>}
              {available.workstations && <TabsTrigger value="workstations">Станции</TabsTrigger>}
              {available.audit && <TabsTrigger value="audit">Журнал</TabsTrigger>}
              {available.danger && <TabsTrigger value="danger">Опасная зона</TabsTrigger>}
            </ProfileTabsList>

            <TabsContent
              value="main"
              forceMount
              className="flex flex-col gap-5 data-[state=inactive]:hidden"
            >
              {isArchived ? (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
                  Заведение в архиве: его нет в списках и переключателе заведений.
                  Документы, операции и склады сохранены
                </div>
              ) : null}
              <VenueMainSections
                key={JSON.stringify([
                  venue.name,
                  venue.type,
                  venue.address,
                  venue.phone,
                  venue.comment,
                  venue.currency,
                  venue.timezone,
                  venue.default_legal_entity_id,
                  venue.working_hours,
                ])}
                venue={venue}
                legalEntities={legalEntities}
                readOnly={readOnly}
                lockMessage={lockMessage}
              />
            </TabsContent>

            {available.tables && (
              <TabsContent value="tables">
                <VenueTablesTab venueId={venue.id} halls={halls} tables={tables} quickResto={importedFromQuickResto} />
              </TabsContent>
            )}

            {available.payroll && kept("payroll") && (
              <TabsContent
                value="payroll"
                forceMount
                className="data-[state=inactive]:hidden"
              >
                <PayrollSettings venueId={venue.id} />
              </TabsContent>
            )}

            {available.inventory && kept("inventory") && (
              <TabsContent
                value="inventory"
                forceMount
                className="flex flex-col gap-5 data-[state=inactive]:hidden"
              >
                <RecountThresholdsSection
                  key={`${venue.inventory_recount_threshold_sum}|${venue.inventory_recount_threshold_percent}`}
                  venueId={venue.id}
                  initialSum={venue.inventory_recount_threshold_sum}
                  initialPercent={venue.inventory_recount_threshold_percent}
                  canEdit={!readOnly}
                  currency={venue.currency}
                />
                <StockSettingsTab key={venue.id} venueId={venue.id} />
                {canManageTables && <StockActsSettings key={`acts:${venue.id}`} venueId={venue.id} canEdit={!readOnly} />}
                {canManageTables && <ProcessingSettings key={`processing:${venue.id}`} venueId={venue.id} canEdit={!readOnly} />}
              </TabsContent>
            )}

            {available.workstations && workstations && kept("workstations") && (
              <TabsContent value="workstations" forceMount className="data-[state=inactive]:hidden">
                <WorkstationsTab
                  venueId={venue.id}
                  timezone={venue.timezone}
                  initialStations={workstations.rows}
                  initialHomeBlocks={workstations.homeBlocks}
                  initialCheckInSound={workstations.checkInSound}
                />
              </TabsContent>
            )}

            {available.audit && (
              <TabsContent value="audit">
                <EntityAuditTab
                  mode="entity"
                  entityType="venue"
                  entityId={venue.id}
                  canView={canViewAudit}
                  initialEvents={initialAuditEvents}
                  initialHasMore={initialAuditHasMore}
                />
              </TabsContent>
            )}

            {available.danger && (
              <TabsContent value="danger">
                <VenueDangerZone
                  venueId={venue.id}
                  venueName={venue.name}
                  impact={archiveImpact}
                />
              </TabsContent>
            )}
          </Tabs>
        </CardBody>
        </SaveBarScope>
      </CardLayoutFrame>

      <ConfirmDialog
        icon={ArchiveRestore}
        open={restoreOpen}
        onOpenChange={(open) => {
          setRestoreOpen(open);
          if (!open) setRestoreError(null);
        }}
        title={`Восстановить заведение «${venue.name}»?`}
        description="Заведение вернётся в списки и переключатель, сотрудники снова смогут в него переключиться"
        confirmLabel="Восстановить заведение"
        pendingLabel="Восстанавливаем…"
        busy={restoring}
        error={restoreError}
        onConfirm={restore}
      />
    </div>
  );
}

const WEEKDAYS: { key: keyof WorkingHours; label: string }[] = [
  { key: "sun", label: "воскресенье" },
  { key: "mon", label: "понедельник" },
  { key: "tue", label: "вторник" },
  { key: "wed", label: "среда" },
  { key: "thu", label: "четверг" },
  { key: "fri", label: "пятница" },
  { key: "sat", label: "суббота" },
];

/** Часы работы на сегодня по часовому поясу заведения. */
function todayHours(hours: WorkingHours | null, timeZone: string) {
  const name = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone })
    .format(new Date())
    .toLowerCase()
    .slice(0, 3);
  const day = WEEKDAYS.find((d) => d.key === name) ?? WEEKDAYS[0];
  const value: WorkingHoursDay | undefined = hours?.[day.key];
  return {
    weekday: day.label,
    hours: value && !value.closed && value.open && value.close ? `${value.open}–${value.close}` : null,
  };
}
