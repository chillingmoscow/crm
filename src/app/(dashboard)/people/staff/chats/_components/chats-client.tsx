"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
} from "@tanstack/react-table";
import { CheckCheck, Loader2, MessagesSquare, RefreshCw, SearchX } from "lucide-react";
import { toast } from "sonner";

import { PeopleListHeader } from "@/components/people/people-list-header";
import { PersonAvatar } from "@/components/people/person-avatar";
import { PageFrame } from "@/components/shared/page-frame";
import { SegmentSwitch } from "@/components/shared/segment-switch";
import {
  DataTable,
  TableConditions,
  TableControls,
  TablePagination,
  useTableState,
} from "@/components/shared/table";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { actionErrorMessage, unwrapAction } from "@/lib/actions/result";
import { deploySafe } from "@/lib/deploy/client";
import { avatarThumbUrl } from "@/lib/people/avatar-thumb";
import { hasDiscrepancy } from "@/lib/telegram-chats/summary";
import { recheckStaffChats as recheckStaffChatsRaw } from "../actions";
import type { ChatPersonView } from "../context";

const recheckStaffChats = deploySafe(recheckStaffChatsRaw);

type ColKey = "name" | "missing" | "extra" | "checked";
const labels: Record<ColKey, string> = {
  name: "Сотрудник",
  missing: "Не состоит",
  extra: "Лишние",
  checked: "Проверено",
};
const columnConfig = [
  { id: "name", defaultSize: 280 },
  { id: "missing", defaultSize: 320 },
  { id: "extra", defaultSize: 220 },
  { id: "checked", defaultSize: 140 },
];
const sortFields: ColKey[] = ["name", "checked"];
const collator = new Intl.Collator("ru", { sensitivity: "base" });

const dash = (
  <span data-empty className="text-muted-foreground">
    —
  </span>
);

/** «не проверить: …» и «ещё не проверяли: …» — отдельно от «не состоит». */
function unknownNotes(p: ChatPersonView): string[] {
  const notes = (["unknown", "unchecked"] as const).map((state) => {
    const titles = p.statuses.filter((c) => c.expected && c.state === state).map((c) => c.title);
    return titles.length ? `${state === "unknown" ? "не проверить" : "ещё не проверяли"}: ${titles.join(", ")}` : null;
  });
  return notes.filter((n): n is string => n !== null);
}

function Missing({ person }: { person: ChatPersonView }) {
  if (person.summary.blocked) return <span className="text-amber-700 dark:text-amber-400">не проверить: нет Telegram ID</span>;
  const notes = unknownNotes(person);
  if (!person.summary.missing.length && !notes.length) return dash;
  return (
    <span className="block min-w-0 break-words">
      {person.summary.missing.join(", ")}
      {notes.map((note) => (
        <span key={note} className="block text-xs text-muted-foreground">
          {note}
        </span>
      ))}
    </span>
  );
}

function Avatar({ person }: { person: ChatPersonView }) {
  return (
    <PersonAvatar
      name={person.name}
      src={avatarThumbUrl(person.avatarUrl)}
      previewSrc={avatarThumbUrl(person.avatarUrl, 640)}
      fallbackSrc={person.avatarUrl}
    />
  );
}

export function StaffChatsClient({
  initial,
  timezone,
}: {
  initial: { ready: boolean; people: ChatPersonView[] };
  timezone: string;
}) {
  const router = useRouter();
  // Экран обновляет данные сам — ответом действия.
  const [data, setData] = useState(initial);
  const [show, setShow] = useState<"problems" | "all">("problems");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const st = useTableState({ tableId: "people.staff-chats", columns: columnConfig });
  const firstPage = () => st.setPagination((p) => ({ ...p, pageIndex: 0 }));

  const q = st.search.toLocaleLowerCase("ru").trim();
  const people = data.people.filter(
    (p) => (show === "all" || hasDiscrepancy(p.summary)) && (!q || p.name.toLocaleLowerCase("ru").includes(q)),
  );

  // Список укоротился (после проверки) — не оставаться на пустой странице.
  const { setPagination } = st;
  useEffect(() => {
    setPagination((p) => {
      const last = Math.max(0, Math.ceil(people.length / p.pageSize) - 1);
      return p.pageIndex > last ? { ...p, pageIndex: last } : p;
    });
  }, [people.length, st.pagination.pageSize, setPagination]);

  const checked = (at: string | null) => {
    if (!at) return null;
    const day = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", timeZone: timezone });
    const time = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: timezone }).format(new Date(at));
    return day.format(new Date(at)) === day.format(new Date()) ? time : `${day.format(new Date(at))}, ${time}`;
  };

  const recheck = async () => {
    setBusy(true);
    setNote("");
    try {
      const result = unwrapAction(await recheckStaffChats());
      setData({ ready: result.ready, people: result.people });
      setNote(result.note ?? "");
    } catch (e) {
      toast.error(actionErrorMessage(e, "Не получилось. Проверьте интернет и попробуйте ещё раз"));
    } finally {
      setBusy(false);
    }
  };

  const name = (p: ChatPersonView) =>
    p.href ? (
      <Link href={p.href} className="break-words font-medium transition-colors duration-200 hover:text-brand">
        {p.name}
      </Link>
    ) : (
      <span className="break-words font-medium">{p.name}</span>
    );

  const columns: ColumnDef<ChatPersonView>[] = [
    {
      id: "name",
      header: labels.name,
      size: 280,
      minSize: 200,
      enableHiding: false,
      accessorFn: (p) => p.name,
      sortingFn: (a, b) => collator.compare(a.original.name, b.original.name),
      cell: ({ row }) => (
        <span className="flex min-w-0 items-center gap-3">
          <Avatar person={row.original} />
          <span className="min-w-0">
            {name(row.original)}
            {row.original.casual && <span className="block text-xs text-muted-foreground">подменный</span>}
          </span>
        </span>
      ),
    },
    {
      id: "missing",
      header: labels.missing,
      size: 320,
      minSize: 200,
      cell: ({ row }) => <Missing person={row.original} />,
    },
    {
      id: "extra",
      header: labels.extra,
      size: 220,
      minSize: 140,
      cell: ({ row }) =>
        row.original.summary.extra.length ? (
          <span className="block min-w-0 break-words">{row.original.summary.extra.join(", ")}</span>
        ) : (
          dash
        ),
    },
    {
      id: "checked",
      header: labels.checked,
      size: 140,
      minSize: 110,
      accessorFn: (p) => (p.summary.checkedAt ? Date.parse(p.summary.checkedAt) : undefined),
      sortUndefined: "last",
      cell: ({ row }) => {
        const at = checked(row.original.summary.checkedAt);
        return at ? <span className="tabular-nums">{at}</span> : dash;
      },
    },
  ];

  const table = useReactTable({
    data: people,
    columns,
    state: {
      sorting: st.sorting,
      pagination: st.pagination,
      columnSizing: st.columnSizing,
    },
    onSortingChange: st.setSorting,
    onPaginationChange: st.setPagination,
    onColumnSizingChange: st.setColumnSizing,
    getRowId: (p) => p.id,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    autoResetPageIndex: false,
  });
  const changeSorting = (next: typeof st.sorting) => {
    st.setSorting(next);
    firstPage();
  };
  const clearSearch = () => {
    st.setSearch("");
    firstPage();
  };

  return (
    <PageFrame className="flex min-w-0 flex-col gap-4">
      <PeopleListHeader
        title="Чаты"
        count={people.length === data.people.length ? people.length : `${people.length} из ${data.people.length}`}
        actions={
          data.ready && (
            <TableControls
              search={{
                value: st.search,
                onChange: (v) => {
                  st.setSearch(v);
                  firstPage();
                },
                open: st.searchOpen,
                onOpenChange: st.setSearchOpen,
                placeholder: "Имя сотрудника",
              }}
              primaryActions={
                <>
                  <SegmentSwitch
                    ariaLabel="Кого показывать"
                    value={show}
                    onChange={(v) => {
                      setShow(v);
                      firstPage();
                    }}
                    options={[
                      { value: "problems", label: "С расхождениями" },
                      { value: "all", label: "Все" },
                    ]}
                  />
                  <Button
                    size="sm"
                    className="h-9 gap-2 max-sm:w-9 max-sm:px-0"
                    onClick={() => void recheck()}
                    disabled={busy}
                    aria-label={busy ? "Проверяем…" : "Проверить сейчас"}
                  >
                    {busy ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
                    {/* На телефоне рядом с переключателем помещается только значок. */}
                    <span className="max-sm:hidden">{busy ? "Проверяем…" : "Проверить сейчас"}</span>
                  </Button>
                </>
              }
            />
          )
        }
      />
      <p role="status" className="text-xs text-muted-foreground empty:hidden">
        {note}
      </p>
      <TableConditions
        label="Условия списка чатов"
        open={false}
        hasFilters={false}
        sorting={st.sorting}
        onSortingChange={changeSorting}
        sortFields={sortFields}
        sortLabels={labels}
        search={st.search}
        onSearchClear={clearSearch}
        onReset={() => {
          st.setSorting([]);
          clearSearch();
        }}
      />

      {!data.ready ? (
        <EmptyState
          icon={MessagesSquare}
          title="Проверять пока нечего"
          description="Подключите Telegram-бота и добавьте рабочие чаты в «Настройки → Интеграции → Telegram»"
        />
      ) : people.length === 0 ? (
        q ? (
          <EmptyState
            icon={SearchX}
            title="Никого не нашли"
            description="Измените поиск или покажите всех"
            action={
              <Button variant="outline" onClick={clearSearch}>
                Очистить поиск
              </Button>
            }
          />
        ) : data.people.length === 0 ? (
          <EmptyState icon={MessagesSquare} title="В заведении пока некого проверять" />
        ) : (
          <EmptyState
            icon={CheckCheck}
            title="Расхождений нет"
            description="Кого ещё не удалось проверить, видно по кнопке «Все»"
            action={
              <Button variant="outline" onClick={() => setShow("all")}>
                Показать всех
              </Button>
            }
          />
        )
      ) : (
        <>
          <DataTable
            table={table}
            label="Чаты сотрудников"
            labels={labels}
            onColumnSizingChange={st.setColumnSizing}
            sorting={st.sorting}
            onSortingChange={changeSorting}
            sortable={sortFields}
            onRowClick={(row) => row.original.href && router.push(row.original.href)}
            empty={null}
            mobile={{
              label: "Чаты сотрудников",
              nameColumn: "name",
              canOpen: (p) => p.href !== null,
              row: (p) => {
                const at = checked(p.summary.checkedAt);
                const notes = unknownNotes(p);
                return {
                  media: <Avatar person={p} />,
                  title: p.name,
                  meta: [p.casual ? "подменный" : null, at ? `проверено ${at}` : null],
                  // Не `note`: та обрезает на трёх строках, а расхождения нужны целиком.
                  badges: (
                    <span className="block w-full min-w-0 space-y-0.5 break-words text-[13px] leading-[18px] text-muted-foreground empty:hidden">
                      {p.summary.blocked && <span className="block text-amber-700 dark:text-amber-400">Не проверить: нет Telegram ID</span>}
                      {p.summary.missing.length > 0 && <span className="block">Не состоит: {p.summary.missing.join(", ")}</span>}
                      {p.summary.extra.length > 0 && <span className="block">Лишние: {p.summary.extra.join(", ")}</span>}
                      {notes.map((n) => (
                        <span key={n} className="block">
                          {n}
                        </span>
                      ))}
                    </span>
                  ),
                };
              },
            }}
          />
          <TablePagination
            pageIndex={st.pagination.pageIndex}
            pageSize={st.pagination.pageSize}
            total={people.length}
            onPageChange={(pageIndex) => st.setPagination((p) => ({ ...p, pageIndex }))}
            onPageSizeChange={(pageSize) => st.setPagination({ pageIndex: 0, pageSize })}
          />
        </>
      )}
    </PageFrame>
  );
}
