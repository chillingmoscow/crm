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
import { CheckCheck, Eye, EyeOff, Loader2, MessagesSquare, RefreshCw, SearchX, Undo2, X } from "lucide-react";
import { toast } from "sonner";

import { PeopleListHeader } from "@/components/people/people-list-header";
import { PersonAvatar } from "@/components/people/person-avatar";
import { PageFrame } from "@/components/shared/page-frame";
import {
  DataTable,
  ROW_MENU_COLUMN_SIZE,
  TableConditions,
  TableControls,
  TableFilterChip,
  TablePagination,
  TableRowMenu,
  useTableState,
} from "@/components/shared/table";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { actionErrorMessage, unwrapAction } from "@/lib/actions/result";
import { deploySafe } from "@/lib/deploy/client";
import { avatarThumbUrl } from "@/lib/people/avatar-thumb";
import { chatStateLabel, hasDiscrepancy, hasHidden, type ChatStatus } from "@/lib/telegram-chats/summary";
import { recheckStaffChats as recheckStaffChatsRaw, setStaffChatHidden as setStaffChatHiddenRaw } from "../actions";
import type { ChatPersonView } from "../context";

const recheckStaffChats = deploySafe(recheckStaffChatsRaw);
const setStaffChatHidden = deploySafe(setStaffChatHiddenRaw);

const FAILED = "Не получилось. Проверьте интернет и попробуйте ещё раз";

/** По умолчанию — расхождения; остальное выбирают фильтром. */
type Show = "problems" | "hidden" | "all";
const SHOWN: Record<Show, (p: ChatPersonView) => boolean> = {
  problems: (p) => hasDiscrepancy(p.summary),
  hidden: (p) => hasHidden(p.summary),
  all: () => true,
};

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

/** Скрыть или вернуть: `chat` — один чат, `null` — человек целиком. */
type Change = (person: ChatPersonView, chat: ChatStatus | null, hidden: boolean) => void;

const titles = (list: ChatStatus[]) => list.map((c) => c.title).join(", ");

/** Мелкие строки под чатами: «не проверить», «ещё не проверяли», а в полном списке — и убранное со скрытым. */
function notesOf({ summary: s }: ChatPersonView, show: Show): string[] {
  if (show === "hidden") return [];
  const groups: [string, ChatStatus[]][] = [
    ["не проверить", s.unknown.filter((c) => c.state === "unknown")],
    ["ещё не проверяли", s.unknown.filter((c) => c.state === "unchecked")],
    ...(show === "all" ? ([["убран управляющим", s.removed], ["скрыто", s.hidden]] as [string, ChatStatus[]][]) : []),
  ];
  return groups.filter(([, list]) => list.length).map(([label, list]) => `${label}: ${titles(list)}`);
}

function Notes({ notes }: { notes: string[] }) {
  return notes.map((note) => (
    <span key={note} className="block break-words text-xs text-muted-foreground">
      {note}
    </span>
  ));
}

/** Что стоит в столбцах: сами расхождения, а в «Скрытых» — то, что можно вернуть. */
function columnsOf({ summary: s }: ChatPersonView, show: Show): { missing: ChatStatus[]; extra: ChatStatus[] } {
  if (show !== "hidden") return s;
  const isExtra = (c: ChatStatus) => !c.expected && c.state === "member";
  return { missing: s.hidden.filter((c) => !isExtra(c)), extra: s.hidden.filter(isExtra) };
}

/**
 * Чаты с кнопкой у каждого: «✕» — скрыть, стрелка — вернуть. На сенсорном экране
 * чаты идут столбиком по 44px, чтобы соседние кнопки не перекрывались.
 */
function ChatList({ person, chats, restore, busy, onChange }: { person: ChatPersonView; chats: ChatStatus[]; restore: boolean; busy: boolean; onChange: Change }) {
  if (!chats.length) return null;
  return (
    <ul className="flex min-w-0 flex-wrap gap-x-3 [@media(pointer:coarse)]:flex-col">
      {chats.map((chat) => {
        const label = restore ? "Вернуть в список" : "Скрыть из списка";
        // Скрытое могло измениться: человек вступил или чат больше не его должности.
        const now = restore && chat.state !== "absent" && (chat.expected || chat.state !== "member") ? chatStateLabel(chat) : null;
        return (
          <li key={chat.chatId} className="flex min-w-0 max-w-full items-center gap-1 [@media(pointer:coarse)]:min-h-11">
            <span className="min-w-0 break-words">
              {chat.title}
              {now && <span className="text-muted-foreground"> ({now})</span>}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="touch-target size-6 shrink-0 text-muted-foreground hover:text-foreground [&_svg]:size-3.5"
              disabled={busy}
              data-tip={label}
              aria-label={`${label}: ${person.name}, чат «${chat.title}»`}
              onClick={() => onChange(person, chat, !restore)}
            >
              {restore ? <Undo2 /> : <X />}
            </Button>
          </li>
        );
      })}
    </ul>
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
  const [show, setShow] = useState<Show>("problems");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState("");
  const st = useTableState({ tableId: "people.staff-chats", columns: columnConfig });
  const firstPage = () => st.setPagination((p) => ({ ...p, pageIndex: 0 }));

  const q = st.search.toLocaleLowerCase("ru").trim();
  const people = data.people.filter(
    (p) => SHOWN[show](p) && (!q || p.name.toLocaleLowerCase("ru").includes(q)),
  );
  const hiddenCount = data.people.filter(SHOWN.hidden).length;
  const changeShow = (next: Show) => {
    setShow(next);
    firstPage();
  };

  // Список укоротился (скрыли, проверили) — не оставаться на пустой странице.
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
    setChecking(true);
    setNote("");
    try {
      const result = unwrapAction(await recheckStaffChats());
      setData({ ready: result.ready, people: result.people });
      setNote(result.note ?? "");
    } catch (e) {
      toast.error(actionErrorMessage(e, FAILED));
    } finally {
      setBusy(false);
      setChecking(false);
    }
  };

  const change: Change = async (person, chat, hidden) => {
    setBusy(true);
    try {
      setData(unwrapAction(await setStaffChatHidden(person.id, chat?.chatId ?? null, hidden)));
      const title = chat
        ? hidden ? "Расхождение скрыто" : "Чат вернулся в список"
        : hidden ? "Больше не следим за чатами сотрудника" : "Снова следим за чатами сотрудника";
      toast.success(title, {
        description: chat ? `${person.name}, чат «${chat.title}»` : person.name,
        // Скрытое найдётся и позже — фильтром «Скрытые».
        action: hidden ? { label: "Вернуть", onClick: () => void change(person, chat, false) } : undefined,
      });
    } catch (e) {
      toast.error(actionErrorMessage(e, FAILED));
    } finally {
      setBusy(false);
    }
  };
  const list = (person: ChatPersonView, chats: ChatStatus[]) => (
    <ChatList person={person} chats={chats} restore={show === "hidden"} busy={busy} onChange={change} />
  );
  const noIdNote = (p: ChatPersonView) => show !== "hidden" && p.summary.noId;
  /** В «Скрытых» человека целиком возвращает видимая кнопка, а не только меню строки. */
  const followAgain = (p: ChatPersonView) =>
    show === "hidden" && p.summary.ignored ? (
      <Button type="button" variant="outline" size="sm" className="touch-target" disabled={busy} onClick={() => void change(p, null, false)}>
        <Eye className="size-4" /> Следить снова
      </Button>
    ) : null;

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
            {row.original.summary.ignored && <span className="block text-xs text-muted-foreground">не следим за чатами</span>}
          </span>
        </span>
      ),
    },
    {
      id: "missing",
      header: labels.missing,
      size: 320,
      minSize: 200,
      cell: ({ row: { original: p } }) => {
        const chats = columnsOf(p, show).missing;
        const notes = notesOf(p, show);
        const follow = followAgain(p);
        if (!noIdNote(p) && !chats.length && !notes.length && !follow) return dash;
        return (
          <div className="min-w-0">
            {noIdNote(p) && <span className="text-amber-700 dark:text-amber-400">не проверить: нет Telegram ID</span>}
            {follow}
            {list(p, chats)}
            <Notes notes={notes} />
          </div>
        );
      },
    },
    {
      id: "extra",
      header: labels.extra,
      size: 220,
      minSize: 140,
      cell: ({ row: { original: p } }) => {
        const chats = columnsOf(p, show).extra;
        return chats.length ? list(p, chats) : dash;
      },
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
    {
      id: "actions",
      size: ROW_MENU_COLUMN_SIZE,
      minSize: ROW_MENU_COLUMN_SIZE,
      maxSize: ROW_MENU_COLUMN_SIZE,
      enableHiding: false,
      enableResizing: false,
      cell: ({ row: { original: p } }) => (
        <TableRowMenu
          label={`Действия: ${p.name}`}
          actions={[
            p.summary.ignored
              ? { label: "Следить за сотрудником", icon: <Eye />, disabled: busy, onSelect: () => void change(p, null, false) }
              : { label: "Не следить за сотрудником", icon: <EyeOff />, disabled: busy, onSelect: () => void change(p, null, true) },
          ]}
        />
      ),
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
              filters={{ active: show !== "problems", onClick: () => setFiltersOpen((v) => !v) }}
              primaryActions={
                <Button
                  size="sm"
                  className="h-9 gap-2 max-sm:w-9 max-sm:px-0"
                  onClick={() => void recheck()}
                  disabled={busy}
                  aria-label={checking ? "Проверяем…" : "Проверить сейчас"}
                >
                  {checking ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
                  {/* На телефоне рядом с поиском и фильтрами помещается только значок. */}
                  <span className="max-sm:hidden">{checking ? "Проверяем…" : "Проверить сейчас"}</span>
                </Button>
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
        open={filtersOpen && data.ready}
        hasFilters={show !== "problems"}
        sorting={st.sorting}
        onSortingChange={changeSorting}
        sortFields={sortFields}
        sortLabels={labels}
        search={st.search}
        onSearchClear={clearSearch}
        onReset={() => {
          st.setSorting([]);
          setShow("problems");
          clearSearch();
        }}
      >
        <TableFilterChip
          label="Расхождения"
          value={show === "problems" ? "" : show}
          onChange={(v) => changeShow((v || "problems") as Show)}
          options={[
            { value: "", label: "С расхождениями" },
            { value: "hidden", label: hiddenCount ? `Скрытые · ${hiddenCount}` : "Скрытые" },
            { value: "all", label: "Все" },
          ]}
        />
      </TableConditions>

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
            description="Измените поиск или условия списка"
            action={
              <Button variant="outline" onClick={clearSearch}>
                Очистить поиск
              </Button>
            }
          />
        ) : data.people.length === 0 ? (
          <EmptyState icon={MessagesSquare} title="В заведении пока некого проверять" />
        ) : show === "hidden" ? (
          <EmptyState
            icon={EyeOff}
            title="Скрытых нет"
            description="Скрыть чат можно крестиком рядом с ним, а сотрудника целиком — в меню строки"
            action={
              <Button variant="outline" onClick={() => changeShow("problems")}>
                К расхождениям
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={CheckCheck}
            title="Расхождений нет"
            description="Кого ещё не удалось проверить, видно в полном списке"
            action={
              <Button variant="outline" onClick={() => changeShow("all")}>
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
                const { missing, extra } = columnsOf(p, show);
                return {
                  media: <Avatar person={p} />,
                  title: p.name,
                  meta: [p.casual ? "подменный" : null, p.summary.ignored ? "не следим за чатами" : null, at ? `проверено ${at}` : null],
                  // Не `note`: та обрезает на трёх строках, а расхождения нужны целиком.
                  badges: (
                    <div className="w-full min-w-0 space-y-1 text-[13px] leading-[18px] empty:hidden">
                      {noIdNote(p) && <p className="text-amber-700 dark:text-amber-400">Не проверить: нет Telegram ID</p>}
                      {followAgain(p)}
                      {missing.length > 0 && (
                        <div>
                          <p className="text-muted-foreground">{show === "hidden" ? "Скрыто" : "Не состоит"}</p>
                          {list(p, missing)}
                        </div>
                      )}
                      {extra.length > 0 && (
                        <div>
                          <p className="text-muted-foreground">Лишние</p>
                          {list(p, extra)}
                        </div>
                      )}
                      <Notes notes={notesOf(p, show)} />
                    </div>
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
