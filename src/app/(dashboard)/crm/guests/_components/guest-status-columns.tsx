"use client";
import Link from "next/link";
import type { ColumnDef } from "@tanstack/react-table";
import { BellOff, PhoneCall, UserRound } from "lucide-react";
import { ROW_MENU_COLUMN_SIZE, TableRowMenu, type TableRowMenuAction } from "@/components/shared/table";
import { formatRub } from "@/components/shared/money";
import { EMPTY, GuestAvatar } from "@/components/crm/guest-card";
import { GuestStatusBadge } from "@/components/crm/guest-status-badge";
import { formatDateCell } from "@/lib/format/date";
import { formatPhoneDisplay } from "@/lib/format/phone";
import { GUEST_STATUSES, guestIntervalShort, guestStatus, guestStatusSinceText } from "@/lib/guests/status";
import type { GuestListRow } from "@/lib/guests/types";
import { guestItemsText, lastContactText, visitsYearText } from "@/lib/guests/win-back";

/**
 * Столбцы списка гостей на вкладках статусов (507) и общие ячейки обоих видов списка: имя с
 * пометкой о контакте, статус «с 12 ноя», «Визитов» и меню строки («Связались», «Не беспокоить»).
 */

export const guestHref = (id: string) => `/crm/guests/${id}`;
export const guestName = (g: GuestListRow) => g.data.name || "Гость без имени";

/** Имя переносится, а не режется многоточием; под ним — «Не беспокоить» или прошлый контакт. */
export function GuestNameCell({ g, today }: { g: GuestListRow; today: string | null }) {
  const mark = g.dnd ? "Не беспокоить" : g.lastContact ? lastContactText(g.lastContact, today) : null;
  return (
    <div className="flex min-w-0 flex-col">
      {/* Настоящая ссылка в ячейке имени: страницу гостя можно открыть с клавиатуры и в новой вкладке. */}
      <Link
        href={guestHref(g.id)}
        className="break-words text-left font-medium transition-colors duration-200 hover:text-brand"
      >
        {guestName(g)}
      </Link>
      {mark && (
        <span className="inline-flex items-start gap-1 break-words text-[13px] text-muted-foreground">
          {g.dnd && <BellOff aria-hidden className="mt-[3px] size-3.5 shrink-0" />}
          <span className="min-w-0">{mark}</span>
        </span>
      )}
    </div>
  );
}

/** Статус бейджем и рядом «с 12 ноя»; визитов нет или не посчитан — пусто. */
export function GuestStatusCell({ g, today }: { g: GuestListRow; today: string | null }) {
  const s = guestStatus(g.status);
  if (!s) return EMPTY;
  const since = guestStatusSinceText(g.statusSince, today);
  return (
    // «с 12 ноя» уходит под бейдж, если столбец узкий.
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <GuestStatusBadge status={s} tip={GUEST_STATUSES[s].hint} />
      {since && <span className="text-[13px] tabular-nums text-muted-foreground">{since}</span>}
    </span>
  );
}

/** «Визитов»: всего, под ним «за год N»; визитов нет — пусто. */
export function GuestVisitsCell({ g }: { g: GuestListRow }) {
  if (g.visitsTotal <= 0) return EMPTY;
  return (
    <span className="flex flex-col tabular-nums">
      <span>{g.visitsTotal.toLocaleString("ru-RU")}</span>
      <span className="text-[13px] text-muted-foreground">{visitsYearText(g.visits12m)}</span>
    </span>
  );
}

export type GuestRowMenu = {
  onContact: (g: GuestListRow) => void;
  onDnd: (g: GuestListRow) => void;
  onOpen: (g: GuestListRow) => void;
};

/**
 * Меню строки (с правом на подробности гостей): «Связались» и «Не беспокоить»; гостю с
 * «Не беспокоить» — только карточка (снять отметку — там же).
 */
export function guestRowMenuColumn(menu: GuestRowMenu): ColumnDef<GuestListRow> {
  return {
    id: "actions",
    header: () => <span className="sr-only">Действия</span>,
    size: ROW_MENU_COLUMN_SIZE,
    minSize: ROW_MENU_COLUMN_SIZE,
    maxSize: ROW_MENU_COLUMN_SIZE,
    enableHiding: false,
    enableResizing: false,
    cell: ({ row }) => {
      const g = row.original;
      const actions: TableRowMenuAction[] = g.dnd
        ? [{ label: "Открыть карточку", icon: <UserRound />, onSelect: () => menu.onOpen(g) }]
        : [
            { label: "Связались", icon: <PhoneCall />, onSelect: () => menu.onContact(g) },
            { label: "Открыть карточку", icon: <UserRound />, onSelect: () => menu.onOpen(g) },
            { label: "Не беспокоить", icon: <BellOff />, separatorBefore: true, onSelect: () => menu.onDnd(g) },
          ];
      return <TableRowMenu label={`Действия: ${guestName(g)}`} actions={actions} />;
    },
  };
}

// ── Вкладка статуса ──────────────────────────────────────────

export type StatusColKey =
  | "photo"
  | "name"
  | "phone"
  | "status"
  | "visits"
  | "rhythm"
  | "lastVisit"
  | "taste"
  | "avgCheck"
  | "actions";

export const statusTabLabels: Record<StatusColKey, string> = {
  photo: "Фото",
  name: "Гость",
  phone: "Телефон",
  status: "Статус",
  visits: "Визитов",
  rhythm: "Обычно",
  lastVisit: "Последний визит",
  taste: "Любит",
  avgCheck: "Средний чек",
  actions: "Действия",
};
/** Сортировка кликом по заголовку на вкладке статуса (id столбца = ключ сортировки). */
export const statusTabSortable = ["name", "visits", "lastVisit", "avgCheck"] as const;

/** Столбцы вкладки статуса для `useTableState`; «Телефон» — только с правом на подробности. */
const statusTabStateColumns = [
  // Сумма с меню строки (56) — около 1100 px: при 1440 столбцы не сжимаются и заголовки
  // не режутся. Минимум столбца — не уже своего заголовка со значком сортировки.
  { id: "photo", defaultSize: 72 },
  { id: "name", defaultSize: 140 },
  { id: "phone", defaultSize: 170 },
  { id: "status", defaultSize: 115 },
  { id: "visits", defaultSize: 100 },
  { id: "rhythm", defaultSize: 90 },
  { id: "lastVisit", defaultSize: 155 },
  { id: "taste", defaultSize: 90 },
  { id: "avgCheck", defaultSize: 130 },
];
// Меню строки («actions») — служебный столбец: в настройке столбцов его нет, таблица ставит его последним.
export const statusTabColumnsWithDetails = statusTabStateColumns;
export const statusTabColumnsWithoutDetails = statusTabStateColumns.filter((c) => c.id !== "phone");

export function statusTabColumns({
  canDetails,
  today,
  menu,
}: {
  canDetails: boolean;
  today: string | null;
  menu: GuestRowMenu;
}): ColumnDef<GuestListRow>[] {
  return [
    {
      id: "photo",
      header: statusTabLabels.photo,
      size: 72,
      minSize: 72,
      cell: ({ row }) => <GuestAvatar guest={row.original} />,
    },
    {
      id: "name",
      header: statusTabLabels.name,
      size: 140,
      minSize: 140,
      enableHiding: false,
      cell: ({ row }) => <GuestNameCell g={row.original} today={today} />,
    },
    ...(canDetails
      ? [
          {
            id: "phone",
            header: statusTabLabels.phone,
            size: 170,
            minSize: 170,
            cell: ({ row }) =>
              row.original.phone ? (
                <a
                  href={`tel:${row.original.phone}`}
                  onClick={(e) => e.stopPropagation()}
                  className="whitespace-nowrap tabular-nums hover:text-brand"
                >
                  {formatPhoneDisplay(row.original.phone)}
                </a>
              ) : (
                EMPTY
              ),
          } satisfies ColumnDef<GuestListRow>,
        ]
      : []),
    {
      id: "status",
      header: statusTabLabels.status,
      size: 115,
      minSize: 110,
      cell: ({ row }) => <GuestStatusCell g={row.original} today={today} />,
    },
    {
      id: "visits",
      header: statusTabLabels.visits,
      size: 100,
      minSize: 100,
      cell: ({ row }) => <GuestVisitsCell g={row.original} />,
    },
    {
      id: "rhythm",
      header: statusTabLabels.rhythm,
      size: 90,
      minSize: 80,
      cell: ({ row }) => guestIntervalShort(row.original.intervalDays) ?? EMPTY,
    },
    {
      id: "lastVisit",
      header: statusTabLabels.lastVisit,
      size: 155,
      minSize: 152,
      cell: ({ row }) => {
        const value = formatDateCell(row.original.lastVisitAt);
        return value ? <span className="tabular-nums">{value}</span> : EMPTY;
      },
    },
    {
      id: "taste",
      header: statusTabLabels.taste,
      size: 90,
      minSize: 80,
      cell: ({ row }) => {
        const brief = row.original.brief;
        const loves = brief?.loves.length ? brief.loves.join(", ") : null;
        const items = guestItemsText(brief);
        if (!loves && !items) return EMPTY;
        return (
          <span className="flex min-w-0 flex-col break-words">
            {loves && <span>{loves}</span>}
            {items && <span className="text-[13px] text-muted-foreground">{items}</span>}
          </span>
        );
      },
    },
    {
      id: "avgCheck",
      header: statusTabLabels.avgCheck,
      size: 130,
      minSize: 130,
      cell: ({ row }) => (row.original.avgCheck12m != null ? formatRub(row.original.avgCheck12m) : EMPTY),
    },
    ...(canDetails ? [guestRowMenuColumn(menu)] : []),
  ];
}
