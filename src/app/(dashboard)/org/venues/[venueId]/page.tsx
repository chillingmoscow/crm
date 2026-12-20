import type { Metadata } from "next";
import { redirect } from "next/navigation";

import {
  createClient,
  getCachedActiveAccountId,
  getCachedPermissionChecker,
  getCachedUser,
} from "@/lib/supabase/server";
import { asLooseDb } from "@/lib/supabase/loose";
import { listLegalEntities } from "@/lib/org/legal-entities";
import { listAuditEvents } from "@/lib/audit/list";
import type { WorkingHours } from "@/types/database";
import { getVenueArchiveImpact } from "../actions";
import type { WorkstationRow } from "./workstation-read";
import { readCheckInSound, readStationHome, readWorkstations, WORKSTATION_MANAGER_REFUSAL } from "./workstation-read";
import type { HomeBlockSetting } from "@/lib/workstation/home-blocks";
import type { VenueHallRow, VenueTableRow } from "./_components/venue-tables-tab";
import { VenueDetailPage, type VenueDetail, type VenueTab } from "./_components/venue-detail-page";

export const metadata: Metadata = { title: "Заведение" };

const TABS: VenueTab[] = ["main", "tables", "payroll", "inventory", "workstations", "audit"];

export default async function VenueDetailServerPage({
  params,
  searchParams,
}: {
  params: Promise<{ venueId: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const [{ venueId }, { tab }] = await Promise.all([params, searchParams]);
  // Настройки продаж переехали в раздел «Продажи»; старые ссылки ведут туда.
  if (tab === "sales") redirect(`/sales/settings?venue=${encodeURIComponent(venueId)}`);
  const [user, supabase] = await Promise.all([getCachedUser(), createClient()]);
  if (!user) redirect("/login");

  // Карточка открывается по тому же праву, что и список. RLS venues_select
  // пускает к своим заведениям; правка — org.manage_venues (venues_update),
  // архив и удаление — владелец (assertVenueOwner на сервере).
  const can = await getCachedPermissionChecker();
  if (!can("org.view_venues")) redirect("/dashboard");
  const accountId = await getCachedActiveAccountId();
  if (!accountId) redirect("/org/venues");

  const db = asLooseDb(supabase);
  const { data: venue } = await db
    .from<VenueDetail>("venues")
    .select(
      "id, name, type, address, phone, currency, timezone, working_hours, comment, default_legal_entity_id, inventory_recount_threshold_sum, inventory_recount_threshold_percent, archived_at, created_at",
    )
    .eq("id", venueId)
    .eq("account_id", accountId)
    .maybeSingle();
  if (!venue) redirect("/org/venues");

  const canViewAudit = Boolean(can("org.view_audit"));
  const canViewStockRules = Boolean(can("inventory.view_results"));
  const canConfigurePayroll = Boolean(can("payroll.configure"));

  const [{ data: isOwner }, { data: manageTables }, { data: link }, { rows: legalEntities }, archiveImpact, auditResult] =
    await Promise.all([
      supabase.rpc("is_account_owner", { p_account_id: accountId }),
      // Столы и залы — по праву в этом заведении (как их политики), не в активном.
      supabase.rpc("has_venue_permission", { p_venue_id: venueId, p_permission_code: "org.manage_venues" }),
      db
        .from<{ id: string }>("external_entity_links")
        .select("id")
        .eq("account_id", accountId)
        .eq("provider", "quickresto")
        .eq("entity_type", "venue")
        .eq("local_id", venueId)
        .maybeSingle(),
      can("org.view_legal_entities") ? listLegalEntities() : Promise.resolve({ rows: [] }),
      getVenueArchiveImpact(venueId),
      canViewAudit
        ? listAuditEvents({ entityType: "venue", entityId: venueId })
        : Promise.resolve({ events: [], hasMore: false, error: null }),
    ]);

  // Справочник столов — только тем, кто управляет этим заведением.
  const canManageTables = manageTables === true;
  let halls: VenueHallRow[] = [];
  let tables: VenueTableRow[] = [];
  if (canManageTables && !venue.archived_at) {
    const [hallsRes, tablesRes] = await Promise.all([
      supabase
        .from("venue_halls")
        .select("id, name")
        .eq("venue_id", venueId)
        .order("sort_order")
        .order("created_at"),
      supabase
        .from("venue_tables")
        .select("id, hall_id, code, name, comfort_guests, max_guests, seating_note, description, quickresto_table_id, console, is_vip, vip_hour_price, sort_order, archived_at")
        .eq("venue_id", venueId)
        .order("sort_order")
        .order("code"),
    ]);
    halls = hallsRes.data ?? [];
    tables = (tablesRes.data ?? []).map((t) => ({
      id: t.id,
      hallId: t.hall_id,
      code: t.code,
      name: t.name,
      comfortGuests: Math.min(t.comfort_guests ?? t.max_guests, t.max_guests),
      maxGuests: t.max_guests,
      seatingNote: t.seating_note,
      description: t.description,
      quickrestoTableId: t.quickresto_table_id,
      console: t.console === "ps4" || t.console === "ps5" ? t.console : null,
      isVip: t.is_vip,
      vipHourPrice: t.vip_hour_price == null ? null : Number(t.vip_hour_price),
      archived: t.archived_at != null,
    }));
  }

  // Рабочие станции: право управлять этим заведением. Окончательно его проверяет сама
  // workstation_list (has_venue_permission; в сессии станции права нет): её отказ =
  // «вкладки нет». Прочий сбой — вкладка с ошибкой и «Повторить».
  // Главный экран станций грузится вместе со списком, чтобы секция не мигала загрузкой;
  // его сбой не прячет вкладку — секция покажет ошибку и «Повторить».
  let workstations: {
    rows: WorkstationRow[] | null;
    homeBlocks: HomeBlockSetting[] | null;
    checkInSound: boolean | null;
  } | null = null;
  if (canManageTables && !venue.archived_at) {
    const [rowsRes, homeRes, soundRes] = await Promise.allSettled([
      readWorkstations(venueId),
      readStationHome(venueId),
      readCheckInSound(venueId),
    ]);
    const homeBlocks = homeRes.status === "fulfilled" ? homeRes.value : null;
    const checkInSound = soundRes.status === "fulfilled" ? soundRes.value : null;
    const refused = (error: unknown) =>
      error instanceof Error && error.message.includes(WORKSTATION_MANAGER_REFUSAL);
    // Отказ по праву ожидаем (нет права в заведении, сессия станции) — не логируем.
    if (homeRes.status === "rejected" && !refused(homeRes.reason)) {
      console.error("station_home_blocks", homeRes.reason);
    }
    if (soundRes.status === "rejected" && !refused(soundRes.reason)) {
      console.error("station_check_in_sound", soundRes.reason);
    }
    if (rowsRes.status === "fulfilled") {
      workstations = { rows: rowsRes.value, homeBlocks, checkInSound };
    } else {
      const error = rowsRes.reason;
      if (!refused(error)) {
        console.error("workstation_list", error);
        workstations = { rows: null, homeBlocks, checkInSound };
      }
    }
  }

  const requested = TABS.find((t) => t === tab);

  return (
    <VenueDetailPage
      key={`${venueId}:${requested ?? "main"}`}
      venue={{ ...venue, working_hours: (venue.working_hours as WorkingHours | null) ?? null }}
      initialTab={requested}
      importedFromQuickResto={Boolean(link?.id)}
      legalEntities={legalEntities.map((le) => ({ id: le.id, name: le.short_name ?? le.name }))}
      canManage={Boolean(can("org.manage_venues"))}
      canManageTables={canManageTables}
      isOwner={Boolean(isOwner)}
      canViewAudit={canViewAudit}
      canViewStockRules={canViewStockRules}
      canConfigurePayroll={canConfigurePayroll}
      workstations={workstations}
      halls={halls}
      tables={tables}
      archiveImpact={archiveImpact}
      initialAuditEvents={auditResult.events}
      initialAuditHasMore={auditResult.hasMore}
    />
  );
}
