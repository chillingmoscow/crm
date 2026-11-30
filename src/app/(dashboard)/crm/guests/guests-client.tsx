"use client";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import {
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import { arrayMove } from "@dnd-kit/sortable";
import {
  Plus,
  Settings2,
  RefreshCw,
  Camera,
  Archive,
  Undo2,
  SearchX,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { ExpandPanel } from "@/components/shared/overview-toggle";
import { PageFrame } from "@/components/shared/page-frame";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { GuestAvatar, ListInput } from "./_components/guest-ui";
import {
  DataTable,
  TableColumnManager,
  TableConditions,
  TableControls,
  TableFilterChip,
  TableIconButton,
  TablePageHeader,
  TablePagination,
  TableSortPicker,
  useTableState,
} from "@/components/shared/table";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { TimePicker } from "@/components/ui/time-picker";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DrawerAvatar,
  DrawerSection,
  DrawerTimeline,
  DrawerTimelineItem,
} from "@/components/ui/drawer-blocks";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { cn } from "@/lib/utils";
import { formatDateCell } from "@/lib/format/date";
import { formatGuestBirthday } from "@/lib/guests/source";
import {
  defaultGuestRules,
  guestFields,
  type GuestList,
  type Guest,
  type GuestEditable,
  type GuestFilters,
  type GuestConfiguration,
} from "@/lib/guests/types";
import {
  loadGuests as loadGuestsAction,
  saveGuest as saveGuestAction,
  uploadGuestPhoto as uploadGuestPhotoAction,
  guestConfiguration as guestConfigurationAction,
  saveGuestRules as saveGuestRulesAction,
  readGuests as readGuestsAction,
} from "./actions";
import { unwrapAction } from "@/lib/actions/result";
// Действия возвращают ошибку текстом (см. actions.ts); здесь она снова
// становится исключением с русским текстом для прежних try/catch.
const loadGuests = async (...a: Parameters<typeof loadGuestsAction>) =>
  unwrapAction(await loadGuestsAction(...a));
const saveGuest = async (...a: Parameters<typeof saveGuestAction>) =>
  unwrapAction(await saveGuestAction(...a));
const uploadGuestPhoto = async (...a: Parameters<typeof uploadGuestPhotoAction>) =>
  unwrapAction(await uploadGuestPhotoAction(...a));
const guestConfiguration = async (...a: Parameters<typeof guestConfigurationAction>) =>
  unwrapAction(await guestConfigurationAction(...a));
const saveGuestRules = async (...a: Parameters<typeof saveGuestRulesAction>) =>
  unwrapAction(await saveGuestRulesAction(...a));
const readGuests = async (...a: Parameters<typeof readGuestsAction>) =>
  unwrapAction(await readGuestsAction(...a));
// ── Столбцы списка ───────────────────────────────────────────

type ColKey = "photo" | "name" | "group" | "discount" | "birthday" | "updated";
type SortKey = GuestFilters["sort"];

const labels: Record<ColKey, string> = {
  photo: "Фото",
  name: "Гость",
  group: "Группа",
  discount: "Скидка",
  birthday: "День рождения",
  updated: "Обновлено",
};
const columnConfig = [
  { id: "photo", defaultSize: 72 },
  { id: "name", defaultSize: 300 },
  { id: "group", defaultSize: 220 },
  { id: "discount", defaultSize: 110 },
  { id: "birthday", defaultSize: 170 },
  { id: "updated", defaultSize: 150, defaultVisible: false },
];
/** Столбцы, по которым сортирует сервер (id столбца = ключ сортировки). */
const sortFields: SortKey[] = ["name", "group", "birthday", "updated"];
const pageSizes = [25, 50, 100] as const;

function guestSource(g: Guest) {
  return g.data.sourceMissing
    ? "Нет в Quick Resto"
    : g.data.regular
      ? "Постоянный гость"
      : g.qrId
        ? "Quick Resto"
        : "Карточка заведения";
}
const dateTime = (v: string) =>
  new Date(v).toLocaleString("ru-RU", {
    dateStyle: "medium",
    timeStyle: "short",
  });
function birthday(g: Guest) {
  return formatGuestBirthday({
    day: g.data.day ?? null,
    month: g.data.month ?? null,
    year: g.data.year ?? null,
  });
}
/** Пустое значение в таблице — один приглушённый «—» (design-system, «Деньги, числа, даты»). */
const EMPTY = <span className="text-muted-foreground">—</span>;
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-2 text-sm">
      <span className="font-medium">{label}</span>
      {children}
    </label>
  );
}
function CollapsibleSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <DrawerSection
      title={title}
      actions={
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Скрыть" : "Показать"}
        </Button>
      }
    >
      <ExpandPanel open={open}>{children}</ExpandPanel>
    </DrawerSection>
  );
}
/** Заглушка настроек гостей, пока они загружаются. */
function SettingsSkeleton() {
  return (
    <div role="status" aria-label="Загружаем настройки" className="space-y-5">
      {[0, 1, 2].map((i) => (
        <div key={i} className="space-y-2">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-10 w-full" />
        </div>
      ))}
    </div>
  );
}
export function GuestsClient({ initial }: { initial: GuestList }) {
  const st = useTableState({ tableId: "crm.guests", columns: columnConfig });
  const [group, setGroup] = useState(""),
    [birthdayFilter, setBirthdayFilter] = useState<GuestFilters["birthday"]>(""),
    [archived, setArchived] = useState(false),
    [filtersOpen, setFiltersOpen] = useState(false),
    // Сколько гостей в разделе без условий: счётчик у заголовка «N из M».
    // Сервер считает только выборку, поэтому запоминаем ответ без условий.
    [baseTotal, setBaseTotal] = useState<{ active?: number; archive?: number }>({
      active: initial.total,
    });
  // Сервер сортирует по одному полю; пусто — по имени, это не активная сортировка.
  const sort = st.sorting[0];
  const pageSize = pageSizes.find((n) => n === st.pagination.pageSize) ?? 25;
  const filters = useMemo<GuestFilters>(
    () => ({
      search: st.search,
      group,
      birthday: birthdayFilter,
      archived,
      page: st.pagination.pageIndex,
      size: pageSize,
      sort: (sort?.id as SortKey | undefined) ?? "name",
      desc: sort?.desc ?? false,
    }),
    [st.search, group, birthdayFilter, archived, st.pagination.pageIndex, pageSize, sort?.id, sort?.desc],
  );
  const [data, setData] = useState(initial),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(""),
    [cardOpen, setCardOpen] = useState(false),
    [draft, setDraft] = useState<GuestEditable>({ name: "" }),
    [photoUrl, setPhotoUrl] = useState<string | null>(null),
    [saving, setSaving] = useState(false),
    [confirm, setConfirm] = useState<"close" | "close-settings" | null>(null),
    [config, setConfig] = useState<GuestConfiguration | null>(null),
    [settingsOpen, setSettingsOpen] = useState(false),
    [rules, setRules] = useState(defaultGuestRules),
    [rulesReason, setRulesReason] = useState("");
  const request = useRef(crypto.randomUUID()),
    listSequence = useRef(0),
    file = useRef<HTMLInputElement>(null);
  const params = useSearchParams(),
    router = useRouter();
  // Панель здесь — только для нового гостя: карточка открывается своей страницей.
  const dirty = cardOpen && (!!draft.name || Object.keys(draft).length > 1);
  const refresh = useCallback(
    async (f: GuestFilters) => {
      const seq = ++listSequence.current;
      setLoading(true);
      try {
        const next = await loadGuests(f, initial.venueId);
        if (seq === listSequence.current) {
          setData(next);
          setError("");
          if (!f.search.trim() && !f.group && !f.birthday)
            setBaseTotal((old) => ({
              ...old,
              [f.archived ? "archive" : "active"]: next.total,
            }));
        }
      } catch (e) {
        if (seq === listSequence.current)
          setError(
            e instanceof Error ? e.message : "Не удалось загрузить гостей",
          );
      } finally {
        if (seq === listSequence.current) setLoading(false);
      }
    },
    [initial.venueId],
  );
  // Первая страница с фильтрами по умолчанию уже пришла с сервера:
  // перечитывать её сразу после открытия незачем. Как только фильтры
  // изменились, читаем всегда — и при возврате к исходным.
  const [initialFiltersKey] = useState(() => JSON.stringify(filters));
  const filtersTouched = useRef(false);
  useEffect(() => {
    if (!filtersTouched.current && JSON.stringify(filters) === initialFiltersKey) return;
    filtersTouched.current = true;
    const timer = setTimeout(() => {
      void refresh(filters);
    }, 250);
    return () => clearTimeout(timer);
  }, [filters, refresh, initialFiltersKey]);
  const guestHref = (id: string) => `/crm/guests/${id}`;
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh(filters);
    }, 240000);
    return () => clearInterval(timer);
  }, [refresh, filters]);
  function close() {
    setCardOpen(false);
    setConfirm(null);
  }
  function settingsOpenChange(o: boolean) {
    if (saving) return;
    if (
      !o &&
      config &&
      JSON.stringify(rules) !==
        JSON.stringify(config.versions[0]?.config ?? defaultGuestRules)
    ) {
      setConfirm("close-settings");
      return;
    }
    setSettingsOpen(o);
  }
  const firstPage = () => st.setPagination((p) => ({ ...p, pageIndex: 0 }));
  const changeSorting = (next: SortingState) => {
    // Сервер сортирует по одному полю: новое поле заменяет прежнее.
    st.setSorting(next.slice(-1));
    firstPage();
  };
  const hasFilters = !!group || !!birthdayFilter;
  const isFiltered = hasFilters || !!st.search.trim();
  const resetConditions = () => {
    setGroup("");
    setBirthdayFilter("");
    st.setSearch("");
    st.setSorting([]);
    firstPage();
  };
  const toggleArchive = () => {
    setArchived((v) => !v);
    firstPage();
  };
  // «Добавить гостя» из палитры ⌘K ведёт сюда с ?create=1: открываем ту же
  // панель, что и кнопка, и убираем параметр из адреса.
  const createRequested = params.get("create") === "1";
  useEffect(() => {
    if (!createRequested) return;
    router.replace("/crm/guests", { scroll: false });
    if (data.canManage) startCreate();
  }, [createRequested, data.canManage, router]);
  function startCreate() {
    setDraft({ name: "" });
    setPhotoUrl(null);
    request.current = crypto.randomUUID();
    setCardOpen(true);
  }
  async function save() {
    setSaving(true);
    try {
      const result = await saveGuest({
        venue: initial.venueId,
        action: "create",
        id: null,
        revision: 0,
        request: request.current,
        patch: draft,
        reason: "Создание карточки гостя",
      });
      request.current = crypto.randomUUID();
      toast.success("Гость добавлен");
      // Новый гость открывается своей страницей; панель закрывается вместе с уходом.
      router.push(guestHref(result.id));
      setCardOpen(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось сохранить");
    } finally {
      setSaving(false);
    }
  }
  async function photoSelected(f: File | undefined) {
    if (!f) return;
    setSaving(true);
    try {
      const form = new FormData();
      form.set("photo", f);
      const result = await uploadGuestPhoto(initial.venueId, form);
      setDraft((old) => ({ ...old, photoPath: result.path }));
      setPhotoUrl(result.url);
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : "Не удалось загрузить фотографию",
      );
    } finally {
      setSaving(false);
    }
  }
  async function settings() {
    setSettingsOpen(true);
    try {
      const c = await guestConfiguration(initial.venueId);
      setConfig(c);
      setRules(c.versions[0]?.config ?? defaultGuestRules);
      setRulesReason("");
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : "Не удалось загрузить настройки",
      );
      setSettingsOpen(false);
    }
  }
  useEffect(() => {
    if (
      !settingsOpen ||
      !config ||
      !["pending", "running"].includes(config.job?.state ?? "")
    )
      return;
    const timer = setInterval(() => {
      void guestConfiguration(initial.venueId)
        .then((next) => {
          setConfig((old) =>
            old
              ? {
                  ...old,
                  job: next.job,
                  checkedAt: next.checkedAt,
                  rows: next.rows,
                  groups: next.groups,
                }
              : old,
          );
          if (next.job?.state === "done") void refresh(filters);
        })
        .catch(() => {});
    }, 4000);
    return () => clearInterval(timer);
  }, [settingsOpen, config, initial.venueId, refresh, filters]);

  const columns: ColumnDef<Guest>[] = [
    {
      id: "photo",
      header: labels.photo,
      size: 72,
      minSize: 72,
      cell: ({ row }) => <GuestAvatar guest={row.original} />,
    },
    {
      id: "name",
      header: labels.name,
      size: 300,
      minSize: 200,
      enableHiding: false,
      cell: ({ row }) => {
        const g = row.original;
        return (
          <div className="min-w-0">
            {/* Настоящая ссылка в ячейке имени: страницу гостя можно открыть с клавиатуры и в новой вкладке. */}
            <Link
              href={guestHref(g.id)}
              className="block max-w-full truncate text-left font-medium transition-colors duration-200 hover:text-brand"
              data-tip={g.data.name}
            >
              {g.data.name}
            </Link>
            <span className="mt-0.5 block truncate text-xs text-muted-foreground">
              {guestSource(g)}
            </span>
          </div>
        );
      },
    },
    {
      id: "group",
      header: labels.group,
      size: 220,
      minSize: 120,
      cell: ({ row }) => {
        const title = row.original.data.groupTitle;
        return title ? (
          <span className="block truncate" data-tip={title}>
            {title}
          </span>
        ) : (
          EMPTY
        );
      },
    },
    {
      id: "discount",
      header: labels.discount,
      size: 110,
      minSize: 90,
      cell: ({ row }) =>
        row.original.data.discountPercent != null
          ? `${row.original.data.discountPercent}%`
          : EMPTY,
    },
    {
      id: "birthday",
      header: labels.birthday,
      size: 170,
      minSize: 140,
      cell: ({ row }) => {
        const value = birthday(row.original);
        return value && value !== "—" ? (
          <span className="tabular-nums">{value}</span>
        ) : (
          EMPTY
        );
      },
    },
    {
      id: "updated",
      header: labels.updated,
      size: 150,
      minSize: 130,
      cell: ({ row }) => {
        const value = formatDateCell(row.original.updatedAt);
        return value ? <span className="tabular-nums">{value}</span> : EMPTY;
      },
    },
  ];
  const table = useReactTable({
    data: data.rows,
    columns,
    state: {
      sorting: st.sorting,
      columnVisibility: { ...st.columnVisibility, name: true },
      columnOrder: st.columnOrder,
      columnSizing: st.columnSizing,
    },
    manualSorting: true,
    manualPagination: true,
    onSortingChange: st.setSorting,
    onColumnVisibilityChange: st.setColumnVisibility,
    onColumnSizingChange: st.setColumnSizing,
    getRowId: (g) => g.id,
    getCoreRowModel: getCoreRowModel(),
  });
  const base = archived ? baseTotal.archive : baseTotal.active;
  const count = isFiltered
    ? base != null
      ? `${data.total.toLocaleString("ru-RU")} из ${base.toLocaleString("ru-RU")}`
      : data.total.toLocaleString("ru-RU")
    : data.total.toLocaleString("ru-RU");

  return (
    <PageFrame className="flex min-w-0 flex-col gap-4">
      <Breadcrumbs items={[{ label: "CRM" }, { label: "Гости" }]} />
      <TablePageHeader
        title={archived ? "Гости в архиве" : "Гости"}
        count={count}
        actions={
          <TableControls
            search={{
              value: st.search,
              onChange: (v) => {
                st.setSearch(v);
                firstPage();
              },
              open: st.searchOpen,
              onOpenChange: st.setSearchOpen,
              placeholder: data.canDetails ? "Имя или контакт" : "Имя гостя",
            }}
            filters={{
              active: hasFilters,
              onClick: () => setFiltersOpen((v) => !v),
            }}
            sort={{
              active: st.sorting.length > 0,
              content: (
                <TableSortPicker
                  sorting={st.sorting}
                  onChange={changeSorting}
                  fields={sortFields}
                  labels={labels}
                />
              ),
            }}
            columns={{
              content: (
                <TableColumnManager
                  columns={st.columnOrder.map((id) => {
                    const c = table.getColumn(id)!;
                    return {
                      id,
                      label: labels[id as ColKey],
                      visible: c.getIsVisible(),
                      canHide: c.getCanHide(),
                    };
                  })}
                  onVisibilityChange={(id, v) =>
                    table.getColumn(id)?.toggleVisibility(v)
                  }
                  onMoveColumn={(a, b) =>
                    st.setColumnOrder((order) =>
                      arrayMove(order, order.indexOf(a), order.indexOf(b)),
                    )
                  }
                  onReset={st.resetColumns}
                />
              ),
            }}
            secondaryActions={
              <>
                <TableIconButton
                  label={
                    archived ? "Вернуться к активным гостям" : "Архив гостей"
                  }
                  active={archived}
                  pressed={archived}
                  onClick={toggleArchive}
                >
                  <Archive />
                </TableIconButton>
                {data.canConfigure && (
                  <TableIconButton
                    label="Настройки гостей"
                    onClick={() => void settings()}
                  >
                    <Settings2 />
                  </TableIconButton>
                )}
              </>
            }
            primaryActions={
              data.canManage && !archived ? (
                <Button size="sm" className="h-9 gap-2" onClick={startCreate}>
                  <Plus className="size-4" />
                  Добавить гостя
                </Button>
              ) : null
            }
          />
        }
      />
      <TableConditions
        label="Условия списка гостей"
        open={filtersOpen}
        hasFilters={hasFilters}
        sorting={st.sorting}
        onSortingChange={changeSorting}
        sortFields={sortFields}
        sortLabels={labels}
        search={st.search}
        onSearchClear={() => {
          st.setSearch("");
          firstPage();
        }}
        onReset={resetConditions}
      >
        {(filtersOpen || !!group) && (
          <TableFilterChip
            label="Группа"
            value={group}
            onChange={(v) => {
              setGroup(v);
              firstPage();
            }}
            searchPlaceholder={
              data.groups.length > 8 ? "Найти группу" : undefined
            }
            options={[
              { value: "", label: "Все группы" },
              ...data.groups.map((g) => ({ value: g, label: g })),
            ]}
          />
        )}
        {(filtersOpen || !!birthdayFilter) && (
          <TableFilterChip
            label="День рождения"
            value={birthdayFilter}
            onChange={(v) => {
              setBirthdayFilter(v as GuestFilters["birthday"]);
              firstPage();
            }}
            options={[
              { value: "", label: "Все гости" },
              { value: "today", label: "Сегодня" },
              { value: "upcoming", label: "В ближайшие 14 дней" },
            ]}
          />
        )}
      </TableConditions>
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 p-3 text-sm text-destructive"
        >
          <p className="min-w-0 flex-1">{error}</p>
          <Button
            variant="outline"
            size="sm"
            className="h-8"
            onClick={() => void refresh(filters)}
          >
            Повторить
          </Button>
        </div>
      )}
      {data.rows.length === 0 ? (
        isFiltered ? (
          <EmptyState
            icon={SearchX}
            title="Гости не найдены"
            description="Измените условия поиска или сбросьте фильтры"
            action={
              <Button variant="outline" onClick={resetConditions}>
                Очистить все
              </Button>
            }
          />
        ) : archived ? (
          <EmptyState
            icon={Archive}
            title="Архив пуст"
            description="Сюда попадают карточки гостей, убранные из базы"
            action={
              <Button variant="outline" onClick={toggleArchive}>
                К активным гостям
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={Users}
            illustration="empty"
            title="Гостей пока нет"
            description={
              data.canConfigure
                ? "Добавьте карточку гостя или загрузите базу из Quick Resto в настройках"
                : "Добавьте карточку гостя или попросите владельца загрузить базу из Quick Resto"
            }
            action={
              data.canManage ? (
                <Button onClick={startCreate}>
                  <Plus className="mr-2 size-4" />
                  Добавить гостя
                </Button>
              ) : undefined
            }
          />
        )
      ) : (
        <>
          <div
            aria-busy={loading}
            className={cn(
              "transition-opacity duration-200",
              loading && "opacity-60",
            )}
          >
            <DataTable
              table={table}
              label={archived ? "Гости в архиве" : "Гости"}
              labels={labels}
              onColumnSizingChange={st.setColumnSizing}
              sorting={st.sorting}
              onSortingChange={changeSorting}
              sortable={sortFields}
              numeric={["discount"]}
              onRowClick={(row) => router.push(guestHref(row.original.id))}
              empty={null}
              mobile={{
                label: "Карточки гостей",
                nameColumn: "name",
                photoColumn: "photo",
              }}
            />
          </div>
          <TablePagination
            pageIndex={filters.page}
            pageSize={filters.size}
            total={data.total}
            onPageChange={(pageIndex) =>
              st.setPagination((p) => ({ ...p, pageIndex }))
            }
            onPageSizeChange={(size) =>
              st.setPagination({ pageIndex: 0, pageSize: size })
            }
          />
        </>
      )}
      <EditDrawer
        open={cardOpen}
        onOpenChange={(o) => {
          if (!o) {
            if (saving) return;
            if (dirty) setConfirm("close");
            else close();
          }
        }}
        title="Новый гость"
        footer={
          <>
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => {
                if (dirty) setConfirm("close");
                else close();
              }}
            >
              Отмена
            </Button>
            <Button disabled={saving || !draft.name.trim()} onClick={() => void save()}>
              {saving ? "Сохраняем…" : "Добавить гостя"}
            </Button>
          </>
        }
      >
          <fieldset disabled={saving} className="space-y-5">
            <div className="flex flex-wrap items-center gap-3">
              <GuestAvatar large guest={{ data: draft, photoUrl }} />
              <Button
                variant="outline"
                disabled={saving}
                onClick={() => file.current?.click()}
              >
                <Camera className="size-4" />
                {draft.photoPath ? "Изменить фото" : "Прикрепить фото"}
              </Button>
              {draft.photoPath && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setDraft((d) => ({ ...d, photoPath: null }));
                    setPhotoUrl(null);
                  }}
                >
                  Убрать фото
                </Button>
              )}
              <input
                ref={file}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => void photoSelected(e.target.files?.[0])}
              />
            </div>
            <Field label="Имя гостя">
              <Input
                value={draft.name}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, name: e.target.value }))
                }
                maxLength={500}
              />
            </Field>
            <Field label="Телефон и другие контакты">
              <Textarea
                value={draft.contacts ?? ""}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, contacts: e.target.value || null }))
                }
                maxLength={4000}
              />
            </Field>
            <div className="grid grid-cols-3 gap-3">
              {(["day", "month", "year"] as const).map((key, i) => (
                <Field key={key} label={["День", "Месяц", "Год"][i]}>
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={key === "year" ? 1900 : 1}
                    max={key === "day" ? 31 : key === "month" ? 12 : 2100}
                    placeholder="—"
                    value={draft[key] ?? ""}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        [key]: e.target.value ? Number(e.target.value) : null,
                      }))
                    }
                  />
                </Field>
              ))}
            </div>
            <p className="-mt-3 text-xs text-muted-foreground">
              Год рождения можно не указывать.
            </p>
            {(["regular", "recognized"] as const).map((key) => (
              <div key={key} className="flex items-center justify-between">
                <Label htmlFor={`guest-${key}`}>{guestFields[key]}</Label>
                <Switch
                  id={`guest-${key}`}
                  checked={draft[key] === true}
                  onCheckedChange={(checked) =>
                    setDraft((d) => ({ ...d, [key]: checked }))
                  }
                />
              </div>
            ))}
            <Field label="Заметки">
              <Textarea
                rows={4}
                maxLength={4000}
                value={draft.note ?? ""}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, note: e.target.value || null }))
                }
              />
            </Field>
            <CollapsibleSection title="Предпочтения и подробности">
              <div className="space-y-4">
                {(
                  [
                    "instagram",
                    "gender",
                    "sociability",
                    "work",
                    "alcohol",
                    "mobility",
                  ] as const
                ).map((key) => (
                  <Field key={key} label={guestFields[key]}>
                    <Input
                      value={draft[key] ?? ""}
                      maxLength={4000}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          [key]: e.target.value || null,
                        }))
                      }
                    />
                  </Field>
                ))}
                {(
                  ["personality", "hobbies", "channels", "benefits"] as const
                ).map((key) => (
                  <Field key={key} label={guestFields[key]}>
                    <ListInput
                      value={draft[key]}
                      onChange={(values) =>
                        setDraft((d) => ({ ...d, [key]: values }))
                      }
                    />
                  </Field>
                ))}
              </div>
            </CollapsibleSection>
          </fieldset>
      </EditDrawer>
      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(o) => {
          if (!o) setConfirm(null);
        }}
        title="Не сохранять изменения?"
        description="Внесённые изменения будут потеряны."
        confirmLabel="Не сохранять"
        cancelLabel="Продолжить редактирование"
        destructive
        icon={Undo2}
        onConfirm={() =>
          confirm === "close-settings"
            ? (setSettingsOpen(false), setConfirm(null))
            : close()
        }
      />
      <EditDrawer
        open={settingsOpen}
        onOpenChange={settingsOpenChange}
        title="Настройки гостей"
        footer={
          config ? (
            <>
              <Button
                variant="outline"
                disabled={saving}
                onClick={() => settingsOpenChange(false)}
              >
                Отмена
              </Button>
              <Button
                disabled={saving || !rulesReason.trim()}
                onClick={async () => {
                  setSaving(true);
                  try {
                    await saveGuestRules(
                      initial.venueId,
                      config.versions[0]?.version ?? 0,
                      rules,
                      rulesReason,
                    );
                    setConfig(await guestConfiguration(initial.venueId));
                    setRulesReason("");
                    toast.success("Настройки сохранены");
                  } catch (e) {
                    toast.error(
                      e instanceof Error ? e.message : "Не удалось сохранить",
                    );
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                Сохранить настройки
              </Button>
            </>
          ) : undefined
        }
      >
        {config ? (
          <>
            <DrawerSection title="Quick Resto">
              <div className="text-sm">
                <p className="text-muted-foreground">
                  {config.checkedAt
                    ? `${config.rows.toLocaleString("ru-RU")} гостей · ${dateTime(config.checkedAt)}`
                    : "База ещё не загружена"}
                </p>
                <p className="mt-2 text-muted-foreground">
                  {config.job?.state === "error"
                    ? config.job.error
                    : config.job?.state === "pending" ||
                        config.job?.state === "running"
                      ? `Обновление: ${config.job.phase === "verify" ? "проверка" : config.job.phase === "publish" ? "сохранение" : "чтение"}, ${config.job.cursor} гостей`
                      : "Группа и скидка обновляются из Quick Resto."}
                </p>
                <Button
                  className="mt-3"
                  variant="outline"
                  disabled={
                    saving ||
                    ["pending", "running"].includes(config.job?.state ?? "")
                  }
                  onClick={async () => {
                    setSaving(true);
                    try {
                      await readGuests(initial.venueId);
                      setConfig(await guestConfiguration(initial.venueId));
                      toast.success("Обновление запущено");
                    } catch (e) {
                      toast.error(
                        e instanceof Error ? e.message : "Не удалось запустить",
                      );
                    } finally {
                      setSaving(false);
                    }
                  }}
                >
                  <RefreshCw className="size-4" />
                  Обновить базу
                </Button>
                <Button
                  className="mt-3 ml-2"
                  variant="ghost"
                  onClick={() =>
                    void guestConfiguration(initial.venueId)
                      .then((next) => {
                        setConfig((old) =>
                          old
                            ? {
                                ...old,
                                job: next.job,
                                checkedAt: next.checkedAt,
                                rows: next.rows,
                                groups: next.groups,
                              }
                            : old,
                        );
                        void refresh(filters);
                      })
                      .catch(() => toast.error("Не удалось проверить обновление"))
                  }
                >
                  Проверить
                </Button>
              </div>
              <div className="flex items-center justify-between">
                <Label htmlFor="guest-auto">Обновлять автоматически</Label>
                <Switch
                  id="guest-auto"
                  checked={rules.autoRead}
                  onCheckedChange={(autoRead) =>
                    setRules((r) => ({
                      ...r,
                      autoRead,
                      ...(!autoRead
                        ? {
                            birthdayToday: false,
                            birthdayUpcoming: false,
                            groupTransitions: false,
                          }
                        : {}),
                    }))
                  }
                />
              </div>
              <Field label="Интервал обновления, минут">
                <Input
                  type="number"
                  min={15}
                  max={1440}
                  value={rules.intervalMinutes}
                  onChange={(e) =>
                    setRules((r) => ({
                      ...r,
                      intervalMinutes: Number(e.target.value),
                    }))
                  }
                />
              </Field>
            </DrawerSection>
            <DrawerSection title="Дни рождения">
              {(["birthdayToday", "birthdayUpcoming"] as const).map((k, i) => (
                <div key={k} className="flex items-center justify-between">
                  <Label htmlFor={k}>
                    {i === 0
                      ? "Напомнить в день рождения"
                      : "Напомнить заранее"}
                  </Label>
                  <Switch
                    id={k}
                    disabled={!rules.autoRead}
                    checked={rules[k]}
                    onCheckedChange={(v) => setRules((r) => ({ ...r, [k]: v }))}
                  />
                </div>
              ))}
              {rules.birthdayUpcoming && (
                <Field label="За сколько дней">
                  <Input
                    type="number"
                    min={1}
                    max={60}
                    value={rules.leadDays}
                    onChange={(e) =>
                      setRules((r) => ({
                        ...r,
                        leadDays: Number(e.target.value),
                      }))
                    }
                  />
                </Field>
              )}
              <TimeField
                label="Время уведомления"
                hour={rules.birthdayHour}
                minute={rules.birthdayMinute}
                onChange={(h, m) =>
                  setRules((r) => ({
                    ...r,
                    birthdayHour: h,
                    birthdayMinute: m,
                  }))
                }
              />
            </DrawerSection>
            <DrawerSection
              title="Новые гости в группе"
              actions={
                <Switch
                  id="guest-group"
                  aria-label="Новые гости в группе"
                  disabled={!rules.autoRead}
                  checked={rules.groupTransitions}
                  onCheckedChange={(groupTransitions) =>
                    setRules((r) => ({ ...r, groupTransitions }))
                  }
                />
              }
            >
              <Select
                value={String(rules.groupId)}
                onValueChange={(v) =>
                  setRules((r) => ({ ...r, groupId: Number(v) }))
                }
              >
                <SelectTrigger>
                  <SelectValue placeholder="Группа Quick Resto" />
                </SelectTrigger>
                <SelectContent>
                  {config.groups.map((g) => (
                    <SelectItem key={g.id} value={String(g.id)}>
                      {g.title} · {g.discountPercent}%
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <TimeField
                label="Время уведомления"
                hour={rules.groupHour}
                minute={rules.groupMinute}
                onChange={(h, m) =>
                  setRules((r) => ({ ...r, groupHour: h, groupMinute: m }))
                }
              />
              <p className="text-xs text-muted-foreground">
                Уведомляем о новых гостях после включения правила. Текущее время
                заведения. Получатели — владелец и пользователи с доступом к
                гостям.
              </p>
            </DrawerSection>
            <DrawerSection title="Основание изменения">
              <Textarea
                aria-label="Основание изменения"
                value={rulesReason}
                onChange={(e) => setRulesReason(e.target.value)}
                maxLength={1000}
              />
            </DrawerSection>
            {config.versions.length > 0 && (
              <DrawerSection title="История настроек">
                <DrawerTimeline>
                  {config.versions.map((v, index) => (
                    <DrawerTimelineItem
                      key={v.id}
                      last={index === config.versions.length - 1}
                      avatar={<DrawerAvatar name={v.actor_name} />}
                      title={`Версия ${v.version}`}
                      meta={`${v.actor_name} · ${dateTime(v.created_at)}`}
                    >
                      <p>{v.reason}</p>
                    </DrawerTimelineItem>
                  ))}
                </DrawerTimeline>
              </DrawerSection>
            )}
          </>
        ) : (
          <SettingsSkeleton />
        )}
      </EditDrawer>
    </PageFrame>
  );
}
function TimeField({
  label,
  hour,
  minute,
  onChange,
}: {
  label: string;
  hour: number;
  minute: number;
  onChange: (h: number, m: number) => void;
}) {
  return (
    <Field label={label}>
      <TimePicker
        value={`${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`}
        clearable={false}
        onChange={(value) => {
          const [h, m] = value.split(":").map(Number);
          if (Number.isInteger(h) && Number.isInteger(m)) onChange(h, m);
        }}
      />
    </Field>
  );
}
