"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { ArchiveRestore, ArrowDown, ArrowUp, Archive, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OptionSelect } from "@/components/ui/option-select";
import { StatusBadge } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ArchiveConfirmDialog } from "@/components/shared/archive-confirm-dialog";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { HardDeleteConfirmDialog } from "@/components/shared/hard-delete-confirm-dialog";
import { DataTable, ROW_MENU_COLUMN_SIZE, TableRowMenu, useTableState } from "@/components/shared/table";
import { unwrapAction } from "@/lib/actions/result";
import { countRu } from "@/lib/format/plural";
import { capacityText } from "@/lib/hall/capacity";
import type { QuickRestoTableOption } from "@/lib/hall/quickresto-tables-parse";
import { DUPLICATE_QUICKRESTO_TABLE_MESSAGE, DUPLICATE_TABLE_CODE_MESSAGE } from "@/lib/hall/schema";
import {
  archiveVenueTable,
  deleteVenueTable,
  listQuickRestoTables,
  reorderVenueTables,
  restoreVenueTable,
  saveVenueTable,
  setVenueTableClosedToday,
} from "../table-actions";
import { createVenueHall, deleteVenueHall, renameVenueHall } from "../hall-actions";

export type VenueHallRow = { id: string; name: string };
export type VenueTableRow = {
  id: string;
  hallId: string;
  code: string;
  name: string;
  comfortGuests: number;
  maxGuests: number;
  seatingNote: string | null;
  description: string | null;
  quickrestoTableId: number | null;
  console: "ps4" | "ps5" | null;
  isVip: boolean;
  vipHourPrice: number | null;
  closedToday: boolean;
  archived: boolean;
};

const LABELS: Record<string, string> = {
  code: "Номер",
  name: "Название",
  capacity: "Гостей",
  features: "Оснащение",
  note: "При рассадке",
  closed: "Закрыт сегодня",
};

// Приставка и VIP — один столбец «Оснащение»: раньше это были два столбца из прочерков.
const COLUMNS = [
  { id: "code", defaultSize: 90 },
  { id: "name", defaultSize: 300 },
  { id: "capacity", defaultSize: 110 },
  { id: "features", defaultSize: 190 },
  { id: "note", defaultSize: 260 },
  { id: "closed", defaultSize: 150 },
];

// Столбец не уже своего заголовка (DS «Ширина столбца не уже его заголовка»).
const MIN_SIZE: Record<string, number> = {
  code: 80,
  name: 120,
  capacity: 80,
  features: 110,
  note: 120,
  closed: 140,
};

const CONSOLE_OPTIONS = [
  { value: "", label: "Нет" },
  { value: "ps4", label: "PS4" },
  { value: "ps5", label: "PS5" },
];

function omitKey<T>(m: Record<string, T>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(m).filter(([k]) => k !== key));
}

const tablesRu = (n: number) => countRu(n, "стол", "стола", "столов");

type Draft = {
  id?: string;
  hallId: string;
  code: string;
  name: string;
  comfortGuests: string;
  maxGuests: string;
  seatingNote: string;
  description: string;
  /** id стола Quick Resto строкой; "" — не связан. */
  quickrestoTableId: string;
  console: string;
  isVip: boolean;
  vipHourPrice: string;
};

function draftOf(row: VenueTableRow | null, hallId: string): Draft {
  if (!row) {
    return {
      hallId, code: "", name: "", comfortGuests: "4", maxGuests: "4", seatingNote: "", description: "",
      quickrestoTableId: "", console: "", isVip: false, vipHourPrice: "",
    };
  }
  return {
    id: row.id,
    hallId: row.hallId,
    code: row.code,
    name: row.name,
    comfortGuests: String(row.comfortGuests),
    maxGuests: String(row.maxGuests),
    seatingNote: row.seatingNote ?? "",
    description: row.description ?? "",
    quickrestoTableId: row.quickrestoTableId == null ? "" : String(row.quickrestoTableId),
    console: row.console ?? "",
    isVip: row.isVip,
    vipHourPrice: row.vipHourPrice == null ? "" : String(row.vipHourPrice),
  };
}

export function VenueTablesTab({
  venueId,
  halls,
  tables,
  quickResto,
}: {
  venueId: string;
  halls: VenueHallRow[];
  tables: VenueTableRow[];
  /** Заведение импортировано из Quick Resto: столы можно связать со столами его схемы. */
  quickResto: boolean;
}) {
  const router = useRouter();
  const st = useTableState({ tableId: "venue-tables.v5", columns: COLUMNS });
  const [pending, startTransition] = useTransition();
  const [showArchived, setShowArchived] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [hallDrawer, setHallDrawer] = useState(false);
  const [hallName, setHallName] = useState("");
  const [hallError, setHallError] = useState<string | null>(null);
  const [hallRenameErrors, setHallRenameErrors] = useState<Record<string, string>>({});
  const [hallEdits, setHallEdits] = useState<Record<string, string>>({});
  const [deleteHall, setDeleteHall] = useState<VenueHallRow | null>(null);
  const [deleteHallError, setDeleteHallError] = useState<string | null>(null);
  const [archiveRow, setArchiveRow] = useState<VenueTableRow | null>(null);
  const [deleteRow, setDeleteRow] = useState<VenueTableRow | null>(null);
  // Столы схемы Quick Resto — читаются один раз, при первом открытии формы стола.
  const [qrTables, setQrTables] = useState<QuickRestoTableOption[] | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const drawerOpen = draft !== null;
  useEffect(() => {
    if (!drawerOpen || !quickResto || qrTables !== null) return;
    let alive = true;
    void listQuickRestoTables(venueId).then((res) => {
      if (!alive) return;
      if (!res.ok) setQrError(res.error);
      else if (res.data.tables) setQrTables(res.data.tables);
      else setQrError(res.data.reason);
    });
    return () => {
      alive = false;
    };
  }, [drawerOpen, quickResto, qrTables, venueId]);

  const hallName_ = (id: string) => halls.find((h) => h.id === id)?.name ?? "Зал";

  // Порядок: залы по порядку, внутри зала живые столы по порядку, архивные — в конце.
  const rows = useMemo(() => {
    const out: VenueTableRow[] = [];
    for (const hall of halls) {
      const inHall = tables.filter((t) => t.hallId === hall.id);
      out.push(...inHall.filter((t) => !t.archived));
      if (showArchived) out.push(...inHall.filter((t) => t.archived));
    }
    return out;
  }, [halls, tables, showArchived]);

  const archivedCount = tables.filter((t) => t.archived).length;
  const liveCount = tables.length - archivedCount;

  const run = (job: () => Promise<unknown>, success?: string) =>
    startTransition(async () => {
      try {
        await job();
        if (success) toast.success(success);
        router.refresh();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Не удалось выполнить действие");
      }
    });

  const move = (t: VenueTableRow, delta: -1 | 1) => {
    const live = tables.filter((x) => x.hallId === t.hallId && !x.archived);
    const i = live.findIndex((x) => x.id === t.id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= live.length) return;
    const ids = live.map((x) => x.id);
    [ids[i], ids[j]] = [ids[j], ids[i]];
    run(async () => unwrapAction(await reorderVenueTables(venueId, t.hallId, ids)));
  };

  const columns = useMemo<ColumnDef<VenueTableRow>[]>(
    () => [
      {
        id: "code",
        header: LABELS.code,
        minSize: MIN_SIZE.code,
        cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.code}</span>,
      },
      {
        id: "name",
        header: LABELS.name,
        minSize: MIN_SIZE.name,
        cell: ({ row }) => (
          <span className="flex min-w-0 flex-col">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate">{row.original.name}</span>
              {row.original.archived ? <StatusBadge tone="neutral">В архиве</StatusBadge> : null}
            </span>
            {row.original.description ? (
              <span className="truncate text-[13px] text-muted-foreground">{row.original.description}</span>
            ) : null}
          </span>
        ),
      },
      {
        id: "capacity",
        header: LABELS.capacity,
        minSize: MIN_SIZE.capacity,
        cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{capacityText(row.original)}</span>,
      },
      {
        id: "features",
        header: LABELS.features,
        minSize: MIN_SIZE.features,
        cell: ({ row }) => {
          const t = row.original;
          if (!t.isVip && !t.console) return <span className="text-muted-foreground">—</span>;
          return (
            <span className="flex min-w-0 items-center gap-1.5">
              {t.isVip ? <StatusBadge tone="accent">VIP</StatusBadge> : null}
              {t.console ? <StatusBadge tone="neutral">{t.console.toUpperCase()}</StatusBadge> : null}
              {t.isVip && t.vipHourPrice != null ? (
                <span className="truncate whitespace-nowrap tabular-nums text-muted-foreground">
                  {t.vipHourPrice.toLocaleString("ru-RU")} ₽/ч
                </span>
              ) : null}
            </span>
          );
        },
      },
      {
        id: "note",
        header: LABELS.note,
        minSize: MIN_SIZE.note,
        cell: ({ row }) =>
          row.original.seatingNote ? (
            <span className="block truncate" data-tip={row.original.seatingNote}>{row.original.seatingNote}</span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: "closed",
        header: LABELS.closed,
        minSize: MIN_SIZE.closed,
        cell: ({ row }) =>
          row.original.archived ? (
            "—"
          ) : (
            <Switch
              checked={row.original.closedToday}
              disabled={pending}
              aria-label={`Не используется сегодня: стол ${row.original.code}`}
              onClick={(e) => e.stopPropagation()}
              onCheckedChange={(checked) =>
                run(async () => unwrapAction(await setVenueTableClosedToday(venueId, row.original.id, checked)))
              }
            />
          ),
      },
      {
        id: "actions",
        size: ROW_MENU_COLUMN_SIZE,
        minSize: ROW_MENU_COLUMN_SIZE,
        maxSize: ROW_MENU_COLUMN_SIZE,
        enableResizing: false,
        cell: ({ row }) => {
          const t = row.original;
          const live = tables.filter((x) => x.hallId === t.hallId && !x.archived);
          const idx = live.findIndex((x) => x.id === t.id);
          return (
            <TableRowMenu
              label={`Действия со столом ${t.code}`}
              actions={
                t.archived
                  ? [
                      {
                        label: "Восстановить",
                        icon: <ArchiveRestore className="size-4" />,
                        disabled: pending,
                        onSelect: () =>
                          run(async () => unwrapAction(await restoreVenueTable(venueId, t.id)), "Стол восстановлен"),
                      },
                      {
                        label: "Удалить навсегда",
                        icon: <Trash2 className="size-4" />,
                        destructive: true,
                        separatorBefore: true,
                        onSelect: () => setDeleteRow(t),
                      },
                    ]
                  : [
                      {
                        label: "Изменить",
                        icon: <Pencil className="size-4" />,
                        onSelect: () => {
                          setDraftError(null);
                          setDraft(draftOf(t, t.hallId));
                        },
                      },
                      {
                        label: "Выше",
                        icon: <ArrowUp className="size-4" />,
                        disabled: pending || idx <= 0,
                        onSelect: () => move(t, -1),
                      },
                      {
                        label: "Ниже",
                        icon: <ArrowDown className="size-4" />,
                        disabled: pending || idx < 0 || idx >= live.length - 1,
                        onSelect: () => move(t, 1),
                      },
                      {
                        label: "В архив",
                        icon: <Archive className="size-4" />,
                        separatorBefore: true,
                        onSelect: () => setArchiveRow(t),
                      },
                    ]
              }
            />
          );
        },
      },
    ],
    // run/move зависят только от props и стабильных setState.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pending, tables, venueId],
  );

  const table = useReactTable({
    data: rows,
    columns,
    getRowId: (r) => r.id,
    state: { columnOrder: [...st.columnOrder, "actions"], columnSizing: st.columnSizing },
    onColumnSizingChange: st.setColumnSizing,
    getCoreRowModel: getCoreRowModel(),
    columnResizeMode: "onChange",
  });

  const openCreate = () => {
    setDraftError(null);
    setDraft(draftOf(null, halls[0]?.id ?? ""));
  };

  const patch = (p: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...p } : d));

  const save = () => {
    if (!draft) return;
    const num = (s: string) => (s.trim() === "" ? NaN : Number(s.replace(",", ".")));
    setDraftError(null);
    startTransition(async () => {
      try {
        unwrapAction(
          await saveVenueTable(venueId, {
            id: draft.id,
            hallId: draft.hallId,
            code: draft.code,
            name: draft.name,
            comfortGuests: num(draft.comfortGuests),
            maxGuests: num(draft.maxGuests),
            seatingNote: draft.seatingNote,
            description: draft.description,
            quickrestoTableId: draft.quickrestoTableId ? Number(draft.quickrestoTableId) : null,
            console: draft.console === "ps4" || draft.console === "ps5" ? draft.console : null,
            isVip: draft.isVip,
            vipHourPrice: draft.isVip && draft.vipHourPrice.trim() !== "" ? num(draft.vipHourPrice) : null,
          }),
        );
        toast.success(draft.id ? "Стол сохранён" : "Стол добавлен");
        setDraft(null);
        router.refresh();
      } catch (e) {
        setDraftError(e instanceof Error ? e.message : "Не удалось сохранить стол");
      }
    });
  };

  const saveHall = () => {
    setHallError(null);
    startTransition(async () => {
      const { error } = await createVenueHall(venueId, hallName);
      if (error) {
        setHallError(error);
        return;
      }
      toast.success("Зал добавлен");
      setHallName("");
      router.refresh();
    });
  };

  const renameHall = (hall: VenueHallRow) => {
    setHallRenameErrors((m) => omitKey(m, hall.id));
    startTransition(async () => {
      const { error } = await renameVenueHall(hall.id, hallEdits[hall.id] ?? hall.name);
      if (error) {
        setHallRenameErrors((m) => ({ ...m, [hall.id]: error }));
        return;
      }
      setHallEdits((m) => omitKey(m, hall.id));
      toast.success("Зал переименован");
      router.refresh();
    });
  };

  const confirmDeleteHall = () => {
    if (!deleteHall) return;
    setDeleteHallError(null);
    startTransition(async () => {
      const { error } = await deleteVenueHall(deleteHall.id);
      if (error) {
        setDeleteHallError(error);
        return;
      }
      setHallEdits((m) => omitKey(m, deleteHall.id));
      setHallRenameErrors((m) => omitKey(m, deleteHall.id));
      setDeleteHall(null);
      toast.success("Зал удалён");
      router.refresh();
    });
  };

  const hallRestriction = (hall: VenueHallRow | null) => {
    if (!hall) return undefined;
    const inHall = tables.filter((t) => t.hallId === hall.id);
    if (inHall.some((t) => !t.archived)) {
      return "В зале есть столы — сначала перенесите их в другой зал или отправьте в архив";
    }
    return inHall.length > 0
      ? "В зале остались архивные столы — сначала удалите их навсегда (в «Показывать архивные»)"
      : undefined;
  };
  const openHalls = () => {
    setHallError(null);
    setHallDrawer(true);
  };

  const codeError = draftError && draftError === DUPLICATE_TABLE_CODE_MESSAGE ? draftError : undefined;
  const qrDuplicateError = draftError && draftError === DUPLICATE_QUICKRESTO_TABLE_MESSAGE ? draftError : undefined;

  // Выбор стола Quick Resto: группы по залам схемы; столы, уже связанные с другими
  // живыми столами, видны, но недоступны.
  const qrGroups = (() => {
    if (!draft || !qrTables) return [];
    const takenBy = new Map(
      tables.filter((t) => !t.archived && t.id !== draft.id && t.quickrestoTableId != null)
        .map((t) => [t.quickrestoTableId as number, t.code]),
    );
    const byHall = new Map<string, { value: string; label: string; disabled?: boolean }[]>();
    for (const t of qrTables) {
      const taken = takenBy.get(t.id);
      byHall.set(t.hall, [
        ...(byHall.get(t.hall) ?? []),
        { value: String(t.id), label: taken ? `${t.title} · связан со столом ${taken}` : t.title, disabled: Boolean(taken) },
      ]);
    }
    return [...byHall].map(([label, options]) => ({ label, options }));
  })();
  const qrOptions = [
    { value: "", label: "Не связан" },
    // Связанный стол, которого нет в списке: схема не загрузилась (связь остаётся) или
    // стол удалили в Quick Resto — показываем по id.
    ...(draft?.quickrestoTableId && !qrTables?.some((t) => String(t.id) === draft.quickrestoTableId)
      ? [{ value: draft.quickrestoTableId, label: `id ${draft.quickrestoTableId}${qrTables ? " — нет в схеме" : ""}` }]
      : []),
  ];
  // Подсказка «подходит по номеру»: стол Quick Resto с тем же номером, ещё ни с чем не связанный.
  const qrByCode = draft && !draft.quickrestoTableId && qrTables
    ? qrTables.find((t) =>
        t.title.trim().toLowerCase() === draft.code.trim().toLowerCase()
        && !tables.some((x) => !x.archived && x.id !== draft.id && x.quickrestoTableId === t.id))
    : undefined;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {tables.length === 0 ? "Столов пока нет" : tablesRu(liveCount)}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {archivedCount > 0 ? (
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={showArchived} onCheckedChange={setShowArchived} />
              Показывать архивные
            </label>
          ) : null}
          <Button variant="outline" size="sm" onClick={openHalls}>
            <Pencil className="size-4" />
            Залы
          </Button>
          <Button size="sm" onClick={openCreate} disabled={halls.length === 0}>
            <Plus className="size-4" />
            Добавить стол
          </Button>
        </div>
      </div>

      {halls.length === 0 ? (
        <EmptyState
          title="В заведении нет залов"
          description="Столы живут в залах: сначала добавьте зал"
          action={
            <Button size="sm" onClick={openHalls}>
              <Plus className="size-4" />
              Добавить зал
            </Button>
          }
        />
      ) : rows.length === 0 ? (
        archivedCount > 0 && !showArchived ? (
          <EmptyState
            title="Все столы в архиве"
            description={`В архиве: ${tablesRu(archivedCount)}. Покажите их, чтобы восстановить, или добавьте новые`}
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button variant="outline" size="sm" onClick={() => setShowArchived(true)}>
                  Показать архивные
                </Button>
                <Button size="sm" onClick={openCreate}>
                  <Plus className="size-4" />
                  Добавить стол
                </Button>
              </div>
            }
          />
        ) : (
          <EmptyState
            title="Столов пока нет"
            description="Добавьте столы: их увидит администратор при записи гостей"
            action={
              <Button size="sm" onClick={openCreate}>
                <Plus className="size-4" />
                Добавить стол
              </Button>
            }
          />
        )
      ) : (
        <DataTable
          table={table}
          label="Столы заведения"
          labels={LABELS}
          onColumnSizingChange={st.setColumnSizing}
          empty={null}
          controlColumns={["actions"]}
          onRowClick={(row) => {
            if (row.original.archived) return;
            setDraftError(null);
            setDraft(draftOf(row.original, row.original.hallId));
          }}
          groups={{
            key: (r) => r.hallId,
            header: (groupRows, key) => (
              <span className="font-medium">
                {hallName_(key)}
                <span className="ml-2 font-normal text-muted-foreground">
                  {tablesRu(groupRows.filter((r) => !r.archived).length)}
                </span>
              </span>
            ),
          }}
          mobile={{ label: "Столы заведения", nameColumn: "name", actionsPlacement: "footer" }}
        />
      )}

      <EditDrawer
        open={draft !== null}
        onOpenChange={(open) => !open && !pending && setDraft(null)}
        title={draft?.id ? "Редактирование стола" : "Новый стол"}
        footer={
          <>
            <Button variant="outline" onClick={() => setDraft(null)} disabled={pending}>
              Отмена
            </Button>
            <Button onClick={save} disabled={pending}>
              {pending ? "Сохраняем…" : draft?.id ? "Сохранить" : "Добавить стол"}
            </Button>
          </>
        }
      >
        {draft ? (
          <>
            <Field label="Зал" required>
              {(control) => (
                <OptionSelect
                  {...control}
                  value={draft.hallId}
                  onValueChange={(v) => patch({ hallId: v })}
                  options={halls.map((h) => ({ value: h.id, label: h.name }))}
                />
              )}
            </Field>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Номер" required error={codeError}>
                {(control) => (
                  <Input {...control} value={draft.code} maxLength={8} placeholder="4" onChange={(e) => patch({ code: e.target.value })} />
                )}
              </Field>
              <Field label="Название" required>
                {(control) => (
                  <Input {...control} value={draft.name} maxLength={60} onChange={(e) => patch({ name: e.target.value })} />
                )}
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Комфортно, гостей" required hint="Сажаем без вопросов">
                {(control) => (
                  <Input {...control} inputMode="numeric" value={draft.comfortGuests} onChange={(e) => patch({ comfortGuests: e.target.value })} />
                )}
              </Field>
              <Field label="Максимум, гостей" required hint="Если потесниться">
                {(control) => (
                  <Input {...control} inputMode="numeric" value={draft.maxGuests} onChange={(e) => patch({ maxGuests: e.target.value })} />
                )}
              </Field>
            </div>
            <Field label="При рассадке" hint="Покажем, когда гостей больше комфортного">
              {(control) => (
                <Input
                  {...control}
                  value={draft.seatingNote}
                  maxLength={300}
                  placeholder="Подставить стул"
                  onChange={(e) => patch({ seatingNote: e.target.value })}
                />
              )}
            </Field>
            <Field label="Описание" hint="Чем зона хороша и кому подходит — для хостес">
              {(control) => (
                <Textarea
                  {...control}
                  rows={5}
                  value={draft.description}
                  maxLength={2000}
                  onChange={(e) => patch({ description: e.target.value })}
                />
              )}
            </Field>
            {quickResto ? (
              <Field
                label="Стол в Quick Resto"
                error={qrDuplicateError}
                hint={
                  qrError ?? (qrByCode ? (
                    <button
                      type="button"
                      className="text-brand hover:underline"
                      onClick={() => patch({ quickrestoTableId: String(qrByCode.id) })}
                    >
                      Подходит по номеру: {qrByCode.title} ({qrByCode.hall}) — связать
                    </button>
                  ) : "По нему чеки Quick Resto относятся к этому столу")
                }
              >
                {(control) => (
                  <OptionSelect
                    {...control}
                    value={draft.quickrestoTableId}
                    onValueChange={(v) => patch({ quickrestoTableId: v })}
                    options={qrOptions}
                    groups={qrGroups}
                    disabled={qrTables === null && !qrError}
                    placeholder={qrTables === null && !qrError ? "Загружаем столы…" : "Не связан"}
                  />
                )}
              </Field>
            ) : null}
            <Field label="Приставка">
              {(control) => (
                <OptionSelect {...control} value={draft.console} onValueChange={(v) => patch({ console: v })} options={CONSOLE_OPTIONS} />
              )}
            </Field>
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="venue-table-vip">VIP-комната</Label>
              <Switch id="venue-table-vip" checked={draft.isVip} onCheckedChange={(v) => patch({ isVip: v })} />
            </div>
            {draft.isVip ? (
              <Field label="Цена часа, ₽" required>
                {(control) => (
                  <Input {...control} inputMode="decimal" value={draft.vipHourPrice} onChange={(e) => patch({ vipHourPrice: e.target.value })} />
                )}
              </Field>
            ) : null}
            {draftError && !codeError && !qrDuplicateError ? (
              <p role="alert" className="text-sm text-destructive">
                {draftError}
              </p>
            ) : null}
          </>
        ) : null}
      </EditDrawer>

      <EditDrawer
        open={hallDrawer}
        onOpenChange={(open) => !open && !pending && setHallDrawer(false)}
        title="Залы"
        footer={<Button onClick={() => setHallDrawer(false)}>Готово</Button>}
      >
        {halls.map((hall) => {
          const value = hallEdits[hall.id] ?? hall.name;
          const changed = value.trim() !== hall.name && value.trim() !== "";
          return (
            <div key={hall.id} className="grid gap-2">
            <div className="flex items-center gap-2">
              <Input
                aria-label={`Название зала ${hall.name}`}
                value={value}
                aria-invalid={hallRenameErrors[hall.id] ? true : undefined}
                onChange={(e) => {
                  setHallEdits((m) => ({ ...m, [hall.id]: e.target.value }));
                  setHallRenameErrors((m) => omitKey(m, hall.id));
                }}
              />
              {changed ? (
                <Button size="sm" onClick={() => renameHall(hall)} disabled={pending}>
                  Сохранить
                </Button>
              ) : null}
              <Button
                variant="ghost"
                size="icon"
                className="shrink-0 text-destructive hover:text-destructive"
                aria-label={`Удалить зал ${hall.name}`}
                onClick={() => {
                  setDeleteHallError(null);
                  setDeleteHall(hall);
                }}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
            {hallRenameErrors[hall.id] ? (
              <p role="alert" className="text-xs text-destructive">
                {hallRenameErrors[hall.id]}
              </p>
            ) : null}
            </div>
          );
        })}
        <Field label="Новый зал" error={hallError ?? undefined}>
          {(control) => (
            <div className="flex items-center gap-2">
              <Input {...control} value={hallName} placeholder="Название" onChange={(e) => setHallName(e.target.value)} />
              <Button variant="outline" onClick={saveHall} disabled={pending || hallName.trim() === ""}>
                Добавить зал
              </Button>
            </div>
          )}
        </Field>
      </EditDrawer>

      <ConfirmDialog
        open={deleteHall !== null}
        onOpenChange={(open) => !open && setDeleteHall(null)}
        tone="destructive"
        title={`Удалить зал «${deleteHall?.name ?? ""}»?`}
        description="Сохранённая схема зала тоже удалится"
        confirmLabel="Удалить зал"
        pendingLabel="Удаляем…"
        busy={pending}
        restriction={hallRestriction(deleteHall)}
        error={deleteHallError}
        onConfirm={confirmDeleteHall}
      />

      {archiveRow ? (
        <ArchiveConfirmDialog
          open
          onOpenChange={(open) => !open && setArchiveRow(null)}
          entityGenitive="стол"
          entityName={archiveRow.name}
          impact={[]}
          description="Стол пропадёт из выбора при записи гостей, брони на него сохранятся. Вернуть его можно в списке: включите «Показывать архивные»."
          onConfirm={async () => {
            const res = await archiveVenueTable(venueId, archiveRow.id);
            if (!res.ok) return { error: res.error };
            setArchiveRow(null);
            toast.success("Стол отправлен в архив");
            router.refresh();
          }}
        />
      ) : null}

      {deleteRow ? (
        <HardDeleteConfirmDialog
          open
          onOpenChange={(open) => !open && setDeleteRow(null)}
          entityGenitive="стол"
          entityName={deleteRow.name}
          impact={[]}
          restrictedBy={[]}
          onConfirm={async () => {
            const res = await deleteVenueTable(venueId, deleteRow.id);
            if (!res.ok) return { error: res.error };
            setDeleteRow(null);
            toast.success("Стол удалён");
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}
