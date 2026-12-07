"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { BellOff, HeartHandshake, PhoneCall, UserRound } from "lucide-react";
import { toast } from "sonner";
import { PageFrame } from "@/components/shared/page-frame";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import {
  DataTable,
  ROW_MENU_COLUMN_SIZE,
  TablePageHeader,
  TablePagination,
  TableRowMenu,
  useTableState,
} from "@/components/shared/table";
import { SegmentSwitch } from "@/components/shared/segment-switch";
import { formatRub } from "@/components/shared/money";
import tabStyle from "@/components/shared/workspace-tabs.module.css";
import { EMPTY, GuestAvatar } from "@/components/crm/guest-card";
import { GuestStatusBadge } from "@/components/crm/guest-status-badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogHotkeyHint,
  DialogIcon,
  DialogTitle,
} from "@/components/ui/dialog";
import { hotkeyEventFrom, hotkeyFromPopup, isConfirmHotkey } from "@/components/ui/dialog-tone";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { unwrapAction } from "@/lib/actions/result";
import { deploySafe, useDeployDraft, useRestoredDraft } from "@/lib/deploy/client";
import { RESTORED_TEXT } from "@/lib/deploy/failure";
import { formatDateCell } from "@/lib/format/date";
import { formatPhoneDisplay } from "@/lib/format/phone";
import { GUEST_STATUSES, guestIntervalText, guestStatusSinceText } from "@/lib/guests/status";
import {
  CONTACT_CHANNELS,
  CONTACT_CHANNEL_LABELS,
  CONTACT_OUTCOME_MAX,
  WIN_BACK_TABS,
  WIN_BACK_TAB_LABELS,
  lastContactText,
  winBackItemsText,
  winBackLovesText,
  type ContactChannel,
  type WinBackTab,
} from "@/lib/guests/win-back";
import { randomUuid } from "@/lib/hall/uuid";
import { cn } from "@/lib/utils";
import {
  guestContactCommand as guestContactCommandRaw,
  loadWinBack,
  type WinBackView,
  type WinBackViewRow,
} from "../actions";

// Пишущее действие — через `deploySafe`: сбой «старая страница» перезагружает экран с
// черновиком окна «Связались» (src/lib/deploy/client.ts).
const guestContactCommand = deploySafe(guestContactCommandRaw);

const crumbs = [{ label: "CRM" }, { label: "Гости", href: "/crm/guests" }, { label: "Кого вернуть" }];

type ColKey = "photo" | "name" | "phone" | "status" | "rhythm" | "lastVisit" | "taste" | "avgCheck" | "contact" | "reach" | "actions";
const labels: Record<ColKey, string> = {
  photo: "Фото",
  name: "Гость",
  phone: "Телефон",
  status: "Статус",
  rhythm: "Ритм",
  lastVisit: "Последний визит",
  taste: "Любит",
  avgCheck: "Средний чек за год",
  contact: "Прошлый контакт",
  reach: "Связь",
  actions: "Действия",
};
const tableColumns = [
  { id: "photo", defaultSize: 72 },
  { id: "name", defaultSize: 220 },
  { id: "phone", defaultSize: 180 },
  { id: "status", defaultSize: 170 },
  { id: "rhythm", defaultSize: 170 },
  { id: "lastVisit", defaultSize: 150 },
  { id: "taste", defaultSize: 240 },
  { id: "avgCheck", defaultSize: 150 },
  { id: "contact", defaultSize: 240 },
  { id: "reach", defaultSize: 140 },
  { id: "actions", defaultSize: ROW_MENU_COLUMN_SIZE },
];
const pageSizes = [25, 50, 100] as const;

const nameOf = (g: Pick<WinBackViewRow, "name">) => g.name ?? "Гость без имени";
const CONTACT_FORM = "guests.return.contact";
type ContactDraft = { guestId: string; name: string; channel: ContactChannel; outcome: string; request: string };
type ContactForm = ContactDraft & { restored: boolean };

/**
 * «Кого вернуть»: гости по вкладкам «Остывают / Не вернулись / Ходят реже / Пропали».
 * Вкладка и страница — в состоянии (адрес экран не пишет), строки читаются серверным
 * действием; после «Связались» и «Не беспокоить» вкладка перечитывается так же.
 */
export function WinBackClient({
  initialTab,
  initial,
  initialError,
}: {
  initialTab: WinBackTab;
  initial: WinBackView | null;
  initialError: string | null;
}) {
  const router = useRouter();
  const st = useTableState({ tableId: "crm.guests.return", columns: tableColumns, defaultPageSize: 50 });
  const [tab, setTab] = useState<WinBackTab>(initialTab);
  const [view, setView] = useState<WinBackView | null>(initial);
  const [error, setError] = useState<string | null>(initialError);
  const [loading, setLoading] = useState(false);
  const pageSize = pageSizes.find((n) => n === st.pagination.pageSize) ?? 50;
  const pageIndex = st.pagination.pageIndex;

  // Перечитывания могут перекрыться (вкладка, страница, после действия): в состояние
  // попадает только последнее.
  const seq = useRef(0);
  const load = useCallback(
    async (q: { tab: WinBackTab; page: number; size: 25 | 50 | 100 }) => {
      const n = ++seq.current;
      setLoading(true);
      try {
        const r = await loadWinBack(q, view?.venueId);
        if (n !== seq.current) return;
        if (!r.ok) {
          setError(r.error);
          return;
        }
        // Последнюю строку страницы убрали действием — на последнюю непустую страницу. Если
        // пересчитанная страница — эта же (гонка с чужим действием), смена страницы ничего не
        // перечитает: показываем ответ как есть.
        if (r.data.rows.length === 0 && q.page > 0 && r.data.total > 0) {
          const last = Math.max(0, Math.ceil(r.data.total / q.size) - 1);
          if (last !== q.page) {
            st.setPagination((p) => ({ ...p, pageIndex: last }));
            return;
          }
        }
        setError(null);
        setView(r.data);
      } catch {
        if (n === seq.current) setError("Нет связи с сервером. Повторите");
      } finally {
        if (n === seq.current) setLoading(false);
      }
    },
    // st.setPagination — постоянная ссылка из useState.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view?.venueId],
  );
  const loadRef = useRef(load);
  loadRef.current = load;
  // Вкладка, страница или их размер изменились — читаем; первое состояние уже пришло с сервера.
  const shown = useRef(`${initialTab}:0:50`);
  useEffect(() => {
    const key = `${tab}:${pageIndex}:${pageSize}`;
    if (key === shown.current) return;
    shown.current = key;
    void loadRef.current({ tab, page: pageIndex, size: pageSize });
  }, [tab, pageIndex, pageSize]);
  const reload = useCallback(() => load({ tab, page: pageIndex, size: pageSize }), [load, tab, pageIndex, pageSize]);

  // ── «Связались» ───────────────────────────────────────────
  const [contact, setContact] = useState<ContactForm | null>(null);
  const [contactBusy, setContactBusy] = useState(false);
  const [contactError, setContactError] = useState<string | null>(null);
  useDeployDraft(CONTACT_FORM, !!contact, contact && ({
    guestId: contact.guestId,
    name: contact.name,
    channel: contact.channel,
    outcome: contact.outcome,
    request: contact.request,
  } satisfies ContactDraft));
  // Окно было открыто, когда приложение обновилось: открываем его снова с введённым и тем
  // же ключом запроса (повтор не запишет контакт дважды).
  const [restored, dropRestored] = useRestoredDraft<ContactDraft>(CONTACT_FORM);
  useEffect(() => {
    if (!restored) return;
    dropRestored();
    if (typeof restored.guestId !== "string" || typeof restored.request !== "string") return;
    setContact({
      guestId: restored.guestId,
      name: restored.name ?? "Гость без имени",
      channel: (CONTACT_CHANNELS as readonly string[]).includes(restored.channel) ? restored.channel : "call",
      outcome: typeof restored.outcome === "string" ? restored.outcome.slice(0, CONTACT_OUTCOME_MAX) : "",
      request: restored.request,
      restored: true,
    });
  }, [restored, dropRestored]);
  const openContact = (g: WinBackViewRow) => {
    setContactError(null);
    // Ключ запроса — на открытое окно, а не на ввод.
    setContact({ guestId: g.id, name: nameOf(g), channel: "call", outcome: "", request: randomUuid(), restored: false });
  };
  const closeContact = () => {
    if (contactBusy) return;
    setContact(null);
    setContactError(null);
  };
  async function saveContact() {
    if (!contact || contactBusy) return;
    // Окно восстановлено после обновления, а список не загрузился: заведения экрана нет.
    if (!view) {
      setContactError("Список не загрузился — нажмите «Повторить»");
      return;
    }
    setContactBusy(true);
    setContactError(null);
    try {
      const done = unwrapAction(
        await guestContactCommand({
          venue: view.venueId,
          action: "contacted",
          guest: contact.guestId,
          channel: contact.channel,
          outcome: contact.outcome.trim() || null,
          request: contact.request,
        }),
      );
      // Повтор после обновления с поправленным вводом (`repeated`): записан прежний контакт.
      setContact(null);
      toast.success(done.repeated ? "Контакт уже был отмечен" : "Отмечено");
      await reload();
    } catch (e) {
      setContactError(e instanceof Error ? e.message : "Не удалось отметить контакт");
    } finally {
      setContactBusy(false);
    }
  }

  // ── «Не беспокоить» ───────────────────────────────────────
  const [dnd, setDnd] = useState<{ guestId: string; name: string; request: string } | null>(null);
  const [dndBusy, setDndBusy] = useState(false);
  const [dndError, setDndError] = useState<string | null>(null);
  async function saveDnd() {
    if (!dnd || dndBusy || !view) return;
    setDndBusy(true);
    setDndError(null);
    try {
      unwrapAction(
        await guestContactCommand({ venue: view.venueId, action: "dnd_set", guest: dnd.guestId, request: dnd.request }),
      );
      setDnd(null);
      toast.success("Гость больше не появится в списке");
      await reload();
    } catch (e) {
      setDndError(e instanceof Error ? e.message : "Не удалось сохранить «Не беспокоить»");
    } finally {
      setDndBusy(false);
    }
  }

  const guestHref = (id: string) => `/crm/guests/${id}`;
  const today = view?.today ?? null;
  const columns: ColumnDef<WinBackViewRow>[] = [
    {
      id: "photo",
      header: labels.photo,
      size: 72,
      minSize: 72,
      cell: ({ row }) => <GuestAvatar guest={{ photoUrl: row.original.photoUrl, data: { name: row.original.name ?? "" } }} />,
    },
    {
      id: "name",
      header: labels.name,
      size: 220,
      minSize: 160,
      enableHiding: false,
      cell: ({ row }) => (
        // Имя переносится, а не обрезается многоточием (дизайн-система, «Имена и длинный текст»).
        <Link
          href={guestHref(row.original.id)}
          className="line-clamp-2 break-words font-medium transition-colors duration-200 hover:text-brand"
        >
          {nameOf(row.original)}
        </Link>
      ),
    },
    {
      id: "phone",
      header: labels.phone,
      size: 180,
      minSize: 170,
      cell: ({ row }) =>
        row.original.phone ? (
          <a href={`tel:${row.original.phone}`} className="whitespace-nowrap tabular-nums hover:text-brand">
            {formatPhoneDisplay(row.original.phone)}
          </a>
        ) : (
          EMPTY
        ),
    },
    {
      id: "status",
      header: labels.status,
      size: 170,
      minSize: 120,
      cell: ({ row }) => {
        const since = guestStatusSinceText(row.original.statusSince, today);
        return (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <GuestStatusBadge status={row.original.status} tip={GUEST_STATUSES[row.original.status].hint} />
            {since && <span className="text-[13px] tabular-nums text-muted-foreground">{since}</span>}
          </span>
        );
      },
    },
    {
      id: "rhythm",
      header: labels.rhythm,
      size: 170,
      minSize: 90,
      cell: ({ row }) => {
        const text = guestIntervalText(row.original.intervalDays);
        return text ? (
          <span className="block break-words sm:truncate" data-tip={text}>
            {text}
          </span>
        ) : (
          EMPTY
        );
      },
    },
    {
      id: "lastVisit",
      header: labels.lastVisit,
      size: 150,
      minSize: 140,
      cell: ({ row }) => {
        const value = formatDateCell(row.original.lastVisit);
        return value ? <span className="tabular-nums">{value}</span> : EMPTY;
      },
    },
    {
      id: "taste",
      header: labels.taste,
      size: 240,
      minSize: 100,
      cell: ({ row }) => {
        const loves = winBackLovesText(row.original.brief);
        const items = winBackItemsText(row.original.brief);
        if (!loves && !items) return EMPTY;
        return (
          <span className="flex min-w-0 flex-col">
            {loves && (
              <span className="break-words sm:truncate" data-tip={loves}>
                {loves}
              </span>
            )}
            {items && (
              <span className="break-words text-[13px] text-muted-foreground sm:truncate" data-tip={items}>
                {items}
              </span>
            )}
          </span>
        );
      },
    },
    {
      id: "avgCheck",
      header: labels.avgCheck,
      size: 150,
      minSize: 150,
      cell: ({ row }) => (row.original.avgCheck12m != null ? formatRub(row.original.avgCheck12m) : EMPTY),
    },
    {
      // Связывались раньше (контакт старше срока скрытия — иначе гостя в списке нет).
      id: "contact",
      header: labels.contact,
      size: 240,
      minSize: 140,
      cell: ({ row }) => {
        const c = row.original.lastContact;
        if (!c) return EMPTY;
        const text = lastContactText(c, today);
        return (
          <span className="block break-words text-[13px] text-muted-foreground sm:truncate" data-tip={text}>
            {text}
          </span>
        );
      },
    },
    {
      id: "reach",
      header: labels.reach,
      size: 140,
      minSize: 130,
      enableHiding: false,
      cell: ({ row }) => (
        <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5" onClick={() => openContact(row.original)}>
          <PhoneCall className="size-3.5" />
          Связались
        </Button>
      ),
    },
    {
      id: "actions",
      header: () => <span className="sr-only">{labels.actions}</span>,
      size: ROW_MENU_COLUMN_SIZE,
      minSize: ROW_MENU_COLUMN_SIZE,
      maxSize: ROW_MENU_COLUMN_SIZE,
      enableHiding: false,
      enableResizing: false,
      cell: ({ row }) => (
        <TableRowMenu
          label={`Действия: ${nameOf(row.original)}`}
          actions={[
            { label: "Связались", icon: <PhoneCall />, onSelect: () => openContact(row.original) },
            { label: "Открыть карточку", icon: <UserRound />, onSelect: () => router.push(guestHref(row.original.id)) },
            {
              label: "Не беспокоить",
              icon: <BellOff />,
              separatorBefore: true,
              onSelect: () => {
                setDndError(null);
                setDnd({ guestId: row.original.id, name: nameOf(row.original), request: randomUuid() });
              },
            },
          ]}
        />
      ),
    },
  ];
  const table = useReactTable({
    data: view?.rows ?? [],
    columns,
    state: {
      columnVisibility: { ...st.columnVisibility, name: true, reach: true, actions: true },
      columnOrder: st.columnOrder,
      columnSizing: st.columnSizing,
    },
    manualPagination: true,
    onColumnVisibilityChange: st.setColumnVisibility,
    onColumnSizingChange: st.setColumnSizing,
    getRowId: (g) => g.id,
    getCoreRowModel: getCoreRowModel(),
  });

  const counts = view?.counts;
  const all = counts ? WIN_BACK_TABS.reduce((s, t) => s + counts[t], 0) : null;
  const body = !view ? (
    <EmptyState
      icon={HeartHandshake}
      title="Не удалось загрузить список"
      description={error ?? "Проверьте соединение и повторите попытку"}
      action={<Button onClick={() => void reload()}>Повторить</Button>}
    />
  ) : view.rows.length === 0 ? (
    <EmptyState
      icon={HeartHandshake}
      illustration="empty"
      title={`«${WIN_BACK_TAB_LABELS[tab]}» — никого`}
      description="Здесь появятся гости, которые давно не заходили. С кем уже связались, вернутся в список через несколько дней, если не придут"
    />
  ) : (
    <>
      <div aria-busy={loading} className={cn("transition-opacity duration-200", loading && "opacity-60")}>
        <DataTable
          table={table}
          label={WIN_BACK_TAB_LABELS[tab]}
          labels={labels}
          onColumnSizingChange={st.setColumnSizing}
          numeric={["avgCheck"]}
          onRowClick={(row) => router.push(guestHref(row.original.id))}
          empty={null}
          mobile={{ label: "Гости", nameColumn: "name", photoColumn: "photo", statusColumn: "status", actionsPlacement: "header" }}
        />
      </div>
      <TablePagination
        pageIndex={pageIndex}
        pageSize={pageSize}
        total={view.total}
        onPageChange={(i) => st.setPagination((p) => ({ ...p, pageIndex: i }))}
        onPageSizeChange={(size) => st.setPagination({ pageIndex: 0, pageSize: size })}
      />
    </>
  );

  return (
    <PageFrame className="flex min-w-0 flex-col gap-4">
      <Breadcrumbs items={crumbs} />
      <TablePageHeader title="Кого вернуть" count={all != null ? all.toLocaleString("ru-RU") : undefined} />
      {error && view && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 p-3 text-sm text-destructive">
          <p className="min-w-0 flex-1">{error}</p>
          <Button variant="outline" size="sm" className="h-8" onClick={() => void reload()}>
            Повторить
          </Button>
        </div>
      )}
      <Tabs
        value={tab}
        onValueChange={(v) => {
          setTab(v as WinBackTab);
          st.setPagination((p) => ({ ...p, pageIndex: 0 }));
        }}
        className={tabStyle.tabs}
      >
        <TabsList aria-label="Кого вернуть">
          {WIN_BACK_TABS.map((t) => (
            <TabsTrigger key={t} value={t} className="tabular-nums">
              {counts ? `${WIN_BACK_TAB_LABELS[t]} (${counts[t].toLocaleString("ru-RU")})` : WIN_BACK_TAB_LABELS[t]}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={tab} className="flex flex-col gap-4">
          {body}
        </TabsContent>
      </Tabs>

      <Dialog open={!!contact} onOpenChange={(o) => !o && closeContact()}>
        <DialogContent
          onKeyDown={(event) => {
            if (!isConfirmHotkey(hotkeyEventFrom(event))) return;
            if (hotkeyFromPopup(event.target as HTMLElement)) return;
            event.preventDefault();
            event.stopPropagation();
            void saveContact();
          }}
        >
          <DialogHeader>
            <DialogIcon tone="default" icon={PhoneCall} />
            <DialogTitle>Связались с гостем</DialogTitle>
            <DialogDescription className="break-words">
              {contact?.name}. Гость пропадёт из списка на время или до своего следующего визита
            </DialogDescription>
          </DialogHeader>
          {contact && (
            <div className="space-y-4">
              {contact.restored && !contactError && (
                <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[13px]">
                  {RESTORED_TEXT}
                </p>
              )}
              <div className="space-y-1.5">
                <Label id="win-back-channel">Как связались</Label>
                <SegmentSwitch
                  ariaLabel="Как связались"
                  value={contact.channel}
                  onChange={(channel) => setContact((c) => (c ? { ...c, channel } : c))}
                  options={CONTACT_CHANNELS.map((c) => ({ value: c, label: CONTACT_CHANNEL_LABELS[c] }))}
                  disabled={contactBusy}
                  className="flex w-full"
                  buttonClassName="flex-1 px-2 text-sm"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="win-back-outcome">Итог</Label>
                <Textarea
                  id="win-back-outcome"
                  rows={3}
                  maxLength={CONTACT_OUTCOME_MAX}
                  placeholder="Например: обещал прийти в пятницу"
                  value={contact.outcome}
                  disabled={contactBusy}
                  onChange={(e) => setContact((c) => (c ? { ...c, outcome: e.target.value } : c))}
                />
                <p className="text-xs text-muted-foreground">
                  Необязательно. Попадёт в заметки гостя
                </p>
              </div>
              {contactError && (
                <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-[13px] text-destructive">
                  {contactError}
                </p>
              )}
            </div>
          )}
          <DialogFooter hint={<DialogHotkeyHint keys={["⌘", "↵"]} label="сохранить" />}>
            <Button type="button" variant="outline" onClick={closeContact} disabled={contactBusy}>
              Отмена
            </Button>
            <Button type="button" onClick={() => void saveContact()} disabled={contactBusy}>
              {contactBusy ? "Сохраняем…" : "Сохранить"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!dnd}
        onOpenChange={(o) => {
          if (!o && !dndBusy) {
            setDnd(null);
            setDndError(null);
          }
        }}
        title={`Не беспокоить гостя «${dnd?.name ?? ""}»?`}
        description="Гость пропадёт из «Кого вернуть» во всех заведениях. Снять отметку можно в карточке гостя"
        confirmLabel="Не беспокоить"
        pendingLabel="Сохраняем…"
        tone="warning"
        icon={BellOff}
        busy={dndBusy}
        error={dndError}
        onConfirm={() => void saveDnd()}
      />
    </PageFrame>
  );
}
