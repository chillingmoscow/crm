"use client";
import { GuestStatusBadge } from "@/components/crm/guest-status-badge";
import { guestStatus } from "@/lib/guests/status";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { APP_NAVIGATE_EVENT, useAppRouter } from "@/hooks/use-app-router";
import {
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import { arrayMove } from "@dnd-kit/sortable";
import { ChevronDown, Plus, Settings, RefreshCw, Archive, SearchX, Users, Combine, Gem, HeartHandshake } from "lucide-react";
import { toast } from "sonner";
import { PageFrame } from "@/components/shared/page-frame";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { ToolbarCountButton } from "@/components/shared/toolbar-count-button";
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
import { EditDrawer } from "@/components/ui/edit-drawer";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ProfileTabsList, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import tabStyle from "@/components/shared/workspace-tabs.module.css";
import {
  DrawerAvatar,
  DrawerSection,
  DrawerTimeline,
  DrawerTimelineItem,
} from "@/components/ui/drawer-blocks";
import { useDiscardGuard } from "@/components/shared/discard-changes-dialog";
import {
  EMPTY,
  GuestAvatar,
  guestBirthday as birthday,
  useGuestCard,
} from "@/components/crm/guest-card";
import { formatRub } from "@/components/shared/money";
import { cn } from "@/lib/utils";
import { countRu } from "@/lib/format/plural";
import { formatDateCell, formatDayMonthShort, formatDayMonthTime } from "@/lib/format/date";
import { formatPhoneDisplay } from "@/lib/format/phone";
import {
  defaultGuestRules,
  guestRulesSchema,
  type GuestList,
  type GuestListRow,
  type GuestAbsent,
  type GuestFilters,
  type GuestConfiguration,
  type GuestRules,
} from "@/lib/guests/types";
import { guestQrStatsLines, guestReadLive, guestReadPollDelay, guestReadProgress } from "@/lib/guests/read-progress";
import {
  loadGuests as loadGuestsAction,
  guestConfiguration as guestConfigurationAction,
  guestPhoneMatchCount as guestPhoneMatchCountAction,
  loadGuestStatusCounts as loadGuestStatusCountsAction,
  saveGuestRules as saveGuestRulesAction,
  readGuests as readGuestsAction,
  loadGuestTaste as loadGuestTasteAction,
  saveGuestTaste as saveGuestTasteAction,
} from "./actions";
import { unwrapAction } from "@/lib/actions/result";
import { describeGuestRulesChange } from "@/lib/guests/rules-text";
import { GuestRulesForm } from "./_components/guest-rules-form";
import { GuestTasteForm } from "./_components/guest-taste-form";
import {
  tasteAfterSave,
  tasteConfigValid,
  tasteConflict as isTasteConflict,
  tasteDirty,
  tasteSavePayload,
  type TasteConfig,
} from "@/lib/guests/taste";
import {
  GUEST_TAB_LABELS,
  splitGuestTabs,
  type GuestStatusRules,
  guestTabExplanation,
  compactGuestStatusRules,
  fullGuestStatusRules,
  guestTabQuery,
  isGuestStatusTab,
  type GuestTab,
} from "@/lib/guests/status";
import type { GuestStatusCounts } from "@/lib/guests/win-back";
import { useGuestContactActions } from "./_components/guest-contact-dialog";
import {
  GuestNameCell,
  GuestStatusCell,
  GuestVisitsCell,
  guestHref,
  guestName,
  guestRowMenuColumn,
  statusTabColumns,
  statusTabColumnsWithDetails,
  statusTabColumnsWithoutDetails,
  statusTabLabels,
  statusTabSortable,
  type GuestRowMenu,
} from "./_components/guest-status-columns";
// Действия возвращают ошибку текстом (см. actions.ts); здесь она снова
// становится исключением с русским текстом для прежних try/catch.
const loadGuests = async (...a: Parameters<typeof loadGuestsAction>) =>
  unwrapAction(await loadGuestsAction(...a));
const guestConfiguration = async (...a: Parameters<typeof guestConfigurationAction>) =>
  unwrapAction(await guestConfigurationAction(...a));
const saveGuestRules = async (...a: Parameters<typeof saveGuestRulesAction>) =>
  unwrapAction(await saveGuestRulesAction(...a));
const readGuests = async (...a: Parameters<typeof readGuestsAction>) =>
  unwrapAction(await readGuestsAction(...a));
const loadGuestTaste = async (...a: Parameters<typeof loadGuestTasteAction>) =>
  unwrapAction(await loadGuestTasteAction(...a));
const saveGuestTaste = async (...a: Parameters<typeof saveGuestTasteAction>) =>
  unwrapAction(await saveGuestTasteAction(...a));
/** Дата и время в поясе заведения (как время задания «Обновить базу»); пояса нет — браузера. */
const dateTime = (v: string, timeZone?: string | null) => {
  try {
    return formatDayMonthTime(v, new Date(), timeZone ?? undefined);
  } catch {
    // Пояс, которого не знает браузер, — пояс браузера.
    return formatDayMonthTime(v);
  }
};
// ── Столбцы списка ───────────────────────────────────────────

type ColKey =
  | "photo"
  | "name"
  | "status"
  | "phone"
  | "group"
  | "discount"
  | "checks"
  | "lastVisit"
  | "regular"
  | "birthday"
  | "since"
  | "updated"
  | "visits"
  | "actions";
type SortKey = GuestFilters["sort"];

const labels: Record<ColKey, string> = {
  photo: "Фото",
  name: "Гость",
  status: "Статус",
  phone: "Телефон",
  group: "Группа",
  discount: "Скидка",
  checks: "Чеков",
  lastVisit: "Последний визит",
  regular: "Постоянный",
  birthday: "День рождения",
  since: "С нами с",
  updated: "Обновлено",
  visits: "Визитов",
  actions: "Действия",
};
/** Столбцы списка; «Телефон» — только с правом на подробности (без него номера нет в ответе). */
const allColumns = [
  { id: "photo", defaultSize: 72 },
  { id: "name", defaultSize: 260 },
  // Телефон — сразу за именем, как на вкладках статусов: на планшете таблица прокручивается вбок,
  // и дальше по ряду номер обрезался краем экрана.
  { id: "phone", defaultSize: 180 },
  { id: "status", defaultSize: 140 },
  { id: "group", defaultSize: 180 },
  { id: "discount", defaultSize: 100 },
  { id: "checks", defaultSize: 100 },
  { id: "lastVisit", defaultSize: 160 },
  { id: "regular", defaultSize: 130 },
  { id: "birthday", defaultSize: 170 },
  { id: "since", defaultSize: 130 },
  { id: "updated", defaultSize: 150, defaultVisible: false },
  // Всего визитов в заведении (507): по умолчанию скрыт, включается в настройке столбцов.
  { id: "visits", defaultSize: 110, defaultVisible: false },
];
// Меню строки («actions») — служебный столбец: в настройке столбцов его нет, таблица ставит его последним.
const columnsWithoutPhone = allColumns.filter((c) => c.id !== "phone");
/** Столбцы, по которым сортирует сервер (id столбца = ключ сортировки). */
const sortFields: SortKey[] = ["name", "group", "checks", "lastVisit", "birthday", "since", "updated", "visits"];
const pageSizes = [25, 50, 100] as const;
/** «Да / нет / все» фильтров-отметок: значение чипа ↔ параметр списка. */
type YesNo = "" | "yes" | "no";
const yesNo = (v: YesNo): boolean | null => (v === "yes" ? true : v === "no" ? false : null);
/**
 * Правила в форме настроек: пороги статусов — целиком (действующие, с подставленными
 * значениями по умолчанию), чтобы поля показывали числа.
 */
const formRules = (raw: GuestRules, statusRules?: Partial<Record<string, number>>): GuestRules => ({
  ...raw,
  statuses: fullGuestStatusRules(statusRules ?? raw.statuses),
});
/** Правила к сохранению: в `statuses` — только отличия от значений по умолчанию. */
const savedRules = (rules: GuestRules): GuestRules => {
  const { statuses, ...rest } = rules;
  const compact = compactGuestStatusRules(fullGuestStatusRules(statuses));
  return compact ? { ...rest, statuses: compact } : rest;
};
/** Значение, по которому отсортирован список: в строке телефона своего места у него нет. */
function sortedValue(g: GuestListRow, sort: string | undefined): string | null {
  switch (sort) {
    case "visits":
      return g.visitsTotal == null ? null : countRu(g.visitsTotal, "визит", "визита", "визитов");
    case "checks":
      return g.checks == null ? null : countRu(g.checks, "чек", "чека", "чеков");
    case "avgCheck":
      return g.avgCheck12m == null ? null : `чек ${formatRub(g.avgCheck12m)}`;
    case "group":
      return g.data.groupTitle || null;
    case "birthday": {
      const value = birthday(g);
      return value && value !== "—" ? value : null;
    }
    case "since":
      return g.since ? `в базе с ${formatDateCell(g.since)}` : null;
    case "updated":
      return g.updatedAt ? `изменён ${formatDateCell(g.updatedAt)}` : null;
    default:
      return null;
  }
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
export function GuestsClient({
  initial,
  initialTab,
  initialCounts,
  initialStatusRules,
  phoneMatches: initialPhoneMatches = 0,
}: {
  initial: GuestList;
  /** Вкладка из адреса (`?tab=`), с ней пришла первая страница. */
  initialTab: GuestTab;
  /** Числа на вкладках; null — не узнали (вкладки без чисел). */
  initialCounts: GuestStatusCounts | null;
  initialStatusRules: GuestStatusRules | null;
  phoneMatches?: number;
}) {
  // Право на подробности не меняется, пока открыт список: набор столбцов — постоянная ссылка.
  // Поиск, сортировка и страница — общие для всех вкладок (`st`); у вкладок статусов свой
  // набор столбцов и их настройка (`stStatus`, от него берутся только столбцы).
  const st = useTableState({
    tableId: "crm.guests",
    columns: initial.canDetails ? allColumns : columnsWithoutPhone,
  });
  const stStatus = useTableState({
    tableId: "crm.guests.status",
    columns: initial.canDetails ? statusTabColumnsWithDetails : statusTabColumnsWithoutDetails,
  });
  // Вкладка — в состоянии, в адрес пишется `history.replaceState` (без перехода Next).
  const [tab, setTab] = useState<GuestTab>(initialTab),
    [counts, setCounts] = useState<GuestStatusCounts | null>(initialCounts),
    [tabRules, setTabRules] = useState<GuestStatusRules | null>(initialStatusRules);
  // Пустые вкладки — под «Ещё». Чисел не было при открытии страницы — ряд остаётся целым, даже
  // когда они придут, и открытая вкладка из ряда не уходит: иначе он прыгал бы под пальцем.
  const [openedTabs, setOpenedTabs] = useState<GuestTab[]>([initialTab]);
  if (!openedTabs.includes(tab)) setOpenedTabs([...openedTabs, tab]);
  const tabRow = useMemo(() => splitGuestTabs(initialCounts && counts, openedTabs), [initialCounts, counts, openedTabs]);
  const [group, setGroup] = useState(""),
    [birthdayFilter, setBirthdayFilter] = useState<GuestFilters["birthday"]>(""),
    [regularFilter, setRegularFilter] = useState<YesNo>(""),
    [absentFilter, setAbsentFilter] = useState<GuestAbsent>(""),
    [notesFilter, setNotesFilter] = useState<YesNo>(""),
    [archived, setArchived] = useState(false),
    [filtersOpen, setFiltersOpen] = useState(false),
    // Сколько гостей в разделе без условий: счётчик у заголовка «N из M».
    // Сервер считает только выборку, поэтому запоминаем ответ без условий.
    // Первая страница пришла с вкладки из адреса: без условий это число всех — только на «Все».
    [baseTotal, setBaseTotal] = useState<{ active?: number; archive?: number }>(
      initialTab === "all" ? { active: initial.total } : {},
    );
  // Открытая по ссылке вкладка (`?tab=lost`) на телефоне прокручивается в видимую часть
  // ряда сама — это делает общий TabsList.
  // В архиве вкладок нет: список — как на «Все».
  const shownTab: GuestTab = archived ? "all" : tab;
  // Вкладка выбрана (выбор сортировки), а строки на экране — ещё прежней вкладки, пока не
  // пришёл ответ: столбцы, приглушение и пустое состояние — по вкладке строк (`dataTab`).
  const statusTab = isGuestStatusTab(shownTab);
  const tabQuery = useMemo(() => guestTabQuery(shownTab), [shownTab]);
  // Сервер сортирует по одному полю; пусто — сортировка вкладки по умолчанию («по вниманию»
  // на вкладке статуса, по имени на остальных), это не активная сортировка. У «по вниманию»
  // направления нет — поэтому её и нет среди сортировок с направлением.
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
      sort: (sort?.id as SortKey | undefined) ?? tabQuery.sort,
      desc: sort?.desc ?? false,
      regular: yesNo(regularFilter),
      absent: absentFilter,
      // Без права на подробности фильтра нет (база его и не применит).
      hasNotes: initial.canDetails ? yesNo(notesFilter) : null,
      ...(tabQuery.status.length > 0 && { status: tabQuery.status }),
    }),
    [
      st.search,
      group,
      birthdayFilter,
      archived,
      st.pagination.pageIndex,
      pageSize,
      sort?.id,
      sort?.desc,
      regularFilter,
      absentFilter,
      notesFilter,
      tabQuery,
      initial.canDetails,
    ],
  );
  const [data, setData] = useState(initial),
    [dataTab, setDataTab] = useState<GuestTab>(initialTab),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(""),
    [saving, setSaving] = useState(false),
    [config, setConfig] = useState<GuestConfiguration | null>(null),
    // Задание чтения из Quick Resto, за которым следит список (отдельно от формы настроек:
    // форма сбрасывается при открытии и может не загрузиться, а слежение — продолжается).
    [watchJob, setWatchJob] = useState<GuestConfiguration["job"]>(null),
    [settingsOpen, setSettingsOpen] = useState(false),
    [rules, setRules] = useState(defaultGuestRules),
    // Вкладки «Настроек гостей»: «Основные» (правила) и «Вкусовые категории» — у каждой своё
    // сохранение; вкусовые категории — сохранённые (`tasteSaved`) и черновик формы (`taste`).
    [settingsTab, setSettingsTab] = useState<"main" | "taste">("main"),
    [tasteSaved, setTasteSaved] = useState<TasteConfig | null>(null),
    [taste, setTaste] = useState<TasteConfig | null>(null),
    [tasteError, setTasteError] = useState<string | null>(null),
    // Сохранение отклонено: настройку уже сохранили в другом окне — над формой «Загрузить актуальное».
    [tasteConflict, setTasteConflict] = useState(false),
    // Пары «Совпадений телефона» появляются после чтения Quick Resto: число перечитывается
    // вместе со списком, когда задание закончилось, и раз в 4 минуты (только владельцу).
    [phoneMatches, setPhoneMatches] = useState(initialPhoneMatches);
  const refreshPhoneMatches = useCallback(() => {
    if (!initial.canConfigure) return;
    void guestPhoneMatchCountAction(initial.venueId)
      .then((r) => {
        if (r.ok) setPhoneMatches(r.data);
      })
      .catch(() => {});
  }, [initial.canConfigure, initial.venueId]);
  // Числа на вкладках — серверным действием в состояние: вместе со списком (раз в 4 минуты,
  // после действий над гостем и сохранения порогов); не получилось — остаются прежними.
  const countsSequence = useRef(0);
  const refreshCounts = useCallback(async () => {
    const seq = ++countsSequence.current;
    try {
      const r = await loadGuestStatusCountsAction(initial.venueId);
      if (r.ok && seq === countsSequence.current) {
        setCounts(r.data.counts);
        setTabRules(r.data.rules);
      }
    } catch {
      // Нет связи — числа прежние, список сообщит об ошибке сам.
    }
  }, [initial.venueId]);
  /** Свежее состояние чтения из Quick Resto — в настройки, не трогая форму правил. */
  const patchConfig = useCallback((next: GuestConfiguration) => {
    setConfig((old) =>
      old
        ? {
            ...old,
            job: next.job,
            checkedAt: next.checkedAt,
            rows: next.rows,
            groups: next.groups,
            timezone: next.timezone,
            qrStats: next.qrStats,
          }
        : old,
    );
  }, []);
  /** То же и в слежение: состояние задания из опроса или после действия в настройках. */
  const applyJob = useCallback(
    (next: GuestConfiguration) => {
      setWatchJob(next.job);
      patchConfig(next);
    },
    [patchConfig],
  );
  /** Задание, замеченное мимоходом (открытие списка, перечитывание раз в 4 минуты): начать
   * следить за ним, только если сейчас не следим за идущим — его состояние ведёт опрос. */
  const noticeJob = useCallback((job: GuestConfiguration["job"]) => {
    setWatchJob((old) => (guestReadLive(old) ? old : job));
  }, []);
  const listSequence = useRef(0);
  const params = useSearchParams(),
    // Переходы экрана (строка, меню строки, новый гость) объявляются (`app:navigate`): пока
    // переход идёт, смена вкладки адрес не пишет (см. `changeTab`).
    router = useAppRouter();
  const refresh = useCallback(
    async (f: GuestFilters) => {
      const seq = ++listSequence.current;
      setLoading(true);
      try {
        const next = await loadGuests(f, initial.venueId);
        if (seq === listSequence.current) {
          setData(next);
          setDataTab(f.archived ? "all" : ((f.status?.[0] as GuestTab | undefined) ?? "all"));
          setError("");
          if (!f.search.trim() && !f.group && !f.birthday && f.regular == null && !f.absent && f.hasNotes == null && !f.status?.length)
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
  // Гость открывается своей страницей (`/crm/guests/<id>`). Панель с общей карточкой
  // (`useGuestCard`) здесь — только для нового гостя: после создания — его страница.
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  /**
   * После записи (контакт, «Не беспокоить», карточка, пороги) — список и числа вкладок
   * серверными действиями в состояние: `revalidatePath` и `router.refresh()` здесь не годятся,
   * экран пишет адрес через `history.replaceState` (CLAUDE.md, «Запись адреса…»).
   */
  const reloadAll = useCallback(
    async () => {
      await Promise.all([refresh(filtersRef.current), refreshCounts()]);
    },
    [refresh, refreshCounts],
  );
  const contactActions = useGuestContactActions({ venueId: initial.venueId, onDone: reloadAll });
  const rowMenu: GuestRowMenu = {
    onContact: (g) => contactActions.openContact({ id: g.id, name: guestName(g) }),
    onDnd: (g) => contactActions.askDnd({ id: g.id, name: guestName(g) }),
    onOpen: (g) => router.push(guestHref(g.id)),
  };
  const card = useGuestCard({
    venueId: initial.venueId,
    onChanged: (change, id) => {
      if (change === "create") {
        card.close();
        router.push(guestHref(id));
        return;
      }
      return reloadAll();
    },
    canBenefitsNew: initial.canConfigure,
    draftForm: "guest.create",
  });
  const { startCreate } = card;
  // Раз в 4 минуты список перечитывается (открытую карточку перечитывает `useGuestCard`).
  // Владельцу заодно перечитывается состояние «Обновить базу»: задание, запущенное с другого
  // устройства уже после открытия списка, тоже начинает отслеживаться.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void refresh(filters);
      void refreshCounts();
      if (initial.canConfigure) {
        refreshPhoneMatches();
        void guestConfiguration(initial.venueId)
          .then((next) => {
            patchConfig(next);
            noticeJob(next.job);
          })
          .catch(() => {});
      }
    }, 240000);
    return () => clearInterval(timer);
  }, [refresh, filters, initial.canConfigure, initial.venueId, patchConfig, noticeJob, refreshPhoneMatches, refreshCounts]);
  const savedConfig = config ? config.versions[0]?.config ?? defaultGuestRules : null;
  // Сравнение полной формы до нормализации: недопустимый ввод («1000» в поле со значением по
  // умолчанию) тоже «изменение» — закрытие панели спросит, а не потеряет набранное молча.
  // savedRules — только для отправки.
  const settingsDirty =
    !!config &&
    JSON.stringify(rules) !==
      JSON.stringify(formRules(savedConfig ?? defaultGuestRules, config.statusRules));
  const rulesValid = guestRulesSchema.safeParse(rules).success;
  const tasteChanged = tasteDirty(tasteSaved, taste);
  const tasteValid = !!taste && tasteConfigValid(taste);
  const settingsGuard = useDiscardGuard(settingsDirty || tasteChanged);
  function settingsOpenChange(o: boolean) {
    if (saving) return;
    if (!o) settingsGuard.guard(() => setSettingsOpen(false));
    else setSettingsOpen(o);
  }
  const firstPage = () => st.setPagination((p) => ({ ...p, pageIndex: 0 }));
  const changeSorting = (next: SortingState) => {
    // Сервер сортирует по одному полю: новое поле заменяет прежнее.
    st.setSorting(next.slice(-1));
    firstPage();
  };
  const hasFilters = !!group || !!birthdayFilter || !!regularFilter || !!absentFilter || !!notesFilter;
  // Пороги пришли вместе с числами вкладок; не пришли — строку не показываем, чтобы не писать чужие числа.
  const tabExplanation = tabRules ? guestTabExplanation(tab, tabRules) : null;
  const isFiltered = hasFilters || !!st.search.trim();
  const resetConditions = () => {
    setGroup("");
    setBirthdayFilter("");
    setRegularFilter("");
    setAbsentFilter("");
    setNotesFilter("");
    st.setSearch("");
    st.setSorting([]);
    firstPage();
  };
  const toggleArchive = () => {
    setArchived((v) => !v);
    firstPage();
  };
  /**
   * Переход со страницы в полёте (строка или имя гостя, меню строки, сайдбар, палитра):
   * `history.replaceState` в это время отменил бы его (CLAUDE.md, «Запись адреса…»), поэтому
   * адрес вкладки ждёт. Переход закончился на этой же странице (сменился адрес) — ожидающая
   * запись не нужна; не случился за 10 с — она пишется.
   */
  const navigating = useRef(false),
    pendingTabUrl = useRef<URL | null>(null);
  const writeTabUrl = (url: URL) => {
    if (navigating.current) pendingTabUrl.current = url;
    else window.history.replaceState(null, "", url);
  };
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      navigating.current = true;
      clearTimeout(timer);
      timer = setTimeout(() => {
        navigating.current = false;
        const url = pendingTabUrl.current;
        pendingTabUrl.current = null;
        if (url) window.history.replaceState(null, "", url);
      }, 10000);
    };
    // Клик по ссылке внутри приложения (имя гостя) — переход Next без `app:navigate`.
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      start();
    };
    window.addEventListener(APP_NAVIGATE_EVENT, start);
    window.addEventListener("popstate", start);
    document.addEventListener("click", onClick, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener(APP_NAVIGATE_EVENT, start);
      window.removeEventListener("popstate", start);
      document.removeEventListener("click", onClick, true);
    };
  }, []);
  // Адрес сменился (переход закончился здесь же или запись вкладки): переход не в полёте.
  useEffect(() => {
    navigating.current = false;
    pendingTabUrl.current = null;
  }, [params]);
  /**
   * Смена вкладки: первая страница и сортировка вкладки по умолчанию; поиск и фильтры
   * остаются. Адрес — `history.replaceState` (`?tab=`, у «Все» — без него): перехода Next нет,
   * данные читает сам экран.
   */
  const changeTab = (next: GuestTab) => {
    if (next === tab) return;
    setTab(next);
    st.setSorting([]);
    firstPage();
    // Список прежней вкладки приглушён сразу, а не через 250 мс до запроса.
    setLoading(true);
    const url = new URL(window.location.href);
    if (next === "all") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    writeTabUrl(url);
  };
  // «Добавить гостя» из палитры ⌘K ведёт сюда с ?create=1: открываем ту же
  // панель, что и кнопка, и убираем параметр из адреса.
  const createRequested = params.get("create") === "1";
  useEffect(() => {
    if (!createRequested) return;
    router.replace(tab === "all" ? "/crm/guests" : `/crm/guests?tab=${tab}`, { scroll: false });
    if (data.canManage) startCreate();
  }, [createRequested, data.canManage, router, startCreate, tab]);
  /** Вкусовые категории — из свежего ответа; сбой — в теле вкладки с повтором. */
  // Ответ прошлого открытия панели, пришедший позже нового, форму не трогает.
  const tasteRequest = useRef(0);
  const loadTaste = useCallback(async () => {
    const req = ++tasteRequest.current;
    setTasteError(null);
    try {
      const t = await loadGuestTaste(initial.venueId);
      if (req !== tasteRequest.current) return;
      setTasteSaved(t);
      setTaste(t);
      setTasteConflict(false);
    } catch (e) {
      if (req !== tasteRequest.current) return;
      setTasteError(e instanceof Error ? e.message : "Не удалось загрузить вкусовые категории");
    }
  }, [initial.venueId]);
  async function settings() {
    // Заготовка, прочитанная при открытии списка, — только для слежения за заданием: правила
    // в форме — из свежего ответа, до него — заглушка.
    setConfig(null);
    setSettingsTab("main");
    setTasteSaved(null);
    setTaste(null);
    setTasteConflict(false);
    setSettingsOpen(true);
    void loadTaste();
    try {
      const c = await guestConfiguration(initial.venueId);
      setConfig(c);
      setWatchJob(c.job);
      setRules(formRules(c.versions[0]?.config ?? defaultGuestRules, c.statusRules));
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : "Не удалось загрузить настройки",
      );
      setSettingsOpen(false);
    }
  }
  // Владельцу: идёт ли уже «Обновить базу» (например, запущено до перезагрузки страницы) —
  // чтобы обновить список, когда задание закончится. Форму настроек этот ответ не трогает:
  // её заполняет только открытие панели (`settings`), иначе ответ, пришедший позже открытия,
  // на миг показал бы правила по умолчанию и затёр бы правку.
  useEffect(() => {
    if (!initial.canConfigure) return;
    let live = true;
    guestConfiguration(initial.venueId)
      .then((c) => {
        if (!live) return;
        noticeJob(c.job);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [initial.canConfigure, initial.venueId, noticeJob]);
  // Пока задание идёт, раз в 10 с читаем его состояние — и при закрытой панели; задание ждёт
  // повтора после сбоя — следующее чтение ко времени повтора. Закончилось — список
  // перечитывается один раз; при закрытой панели — ещё и всплывающее сообщение. Запросы не
  // накладываются: пока предыдущий не ответил, следующий не уходит.
  const jobLive = guestReadLive(watchJob);
  const settingsOpenRef = useRef(settingsOpen);
  settingsOpenRef.current = settingsOpen;
  const watchJobRef = useRef(watchJob);
  watchJobRef.current = watchJob;
  const jobPolling = useRef(false);
  useEffect(() => {
    if (!jobLive) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (job: GuestConfiguration["job"]) => {
      timer = setTimeout(() => void poll(), guestReadPollDelay(job));
    };
    const poll = async () => {
      if (stopped) return;
      if (document.visibilityState !== "visible" || jobPolling.current) return schedule(watchJobRef.current);
      jobPolling.current = true;
      try {
        const next = await guestConfiguration(initial.venueId);
        if (stopped) return;
        if (guestReadLive(next.job)) {
          applyJob(next);
          return schedule(next.job);
        }
        void reloadAll();
        refreshPhoneMatches();
        if (!settingsOpenRef.current) {
          if (next.job?.state === "done") toast.success("База гостей обновлена");
          else if (next.job?.state === "error") toast.error(next.job.error ?? "Не удалось обновить базу гостей");
        }
        // Задание закончилось: слежение останавливается вместе с этим эффектом.
        applyJob(next);
      } catch {
        if (!stopped) schedule(watchJobRef.current);
      } finally {
        jobPolling.current = false;
      }
    };
    schedule(watchJobRef.current);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [jobLive, initial.venueId, reloadAll, applyJob, refreshPhoneMatches]);
  const progress = guestReadProgress(config?.job, config?.timezone);
  const qrLines = config?.checkedAt ? guestQrStatsLines(config.qrStats, config.rows, config.timezone) : [];

  const columns: ColumnDef<GuestListRow>[] = [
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
      minSize: 160,
      enableHiding: false,
      cell: ({ row }) => <GuestNameCell g={row.original} today={data.today} />,
    },
    ...(initial.canDetails
      ? [
          {
            id: "phone",
            header: labels.phone,
            size: 180,
            // Номер целиком («+7 (985) 123-98-76»): уже не сжимаем, даже когда столбцов много.
            minSize: 170,
            cell: ({ row }) =>
              row.original.phone ? (
                <span className="whitespace-nowrap tabular-nums">{formatPhoneDisplay(row.original.phone)}</span>
              ) : (
                EMPTY
              ),
          } satisfies ColumnDef<GuestListRow>,
        ]
      : []),
    {
      // Статус по визитам в этом заведении; пусто — визитов нет или ещё не посчитан.
      id: "status",
      header: labels.status,
      size: 140,
      minSize: 120,
      cell: ({ row }) => <GuestStatusCell g={row.original} today={data.today} />,
    },
    {
      id: "group",
      header: labels.group,
      size: 180,
      minSize: 120,
      cell: ({ row }) => {
        const title = row.original.data.groupTitle;
        return title ? (
          <span className="block break-words">{title}</span>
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
      // Чеки с картой гостя у клиента Quick Resto этого заведения; пусто — связи нет или
      // чеки ещё не прочитаны целиком.
      id: "checks",
      header: labels.checks,
      size: 100,
      minSize: 90,
      cell: ({ row }) =>
        row.original.checks != null ? row.original.checks.toLocaleString("ru-RU") : EMPTY,
    },
    {
      // Самая поздняя из дат: визит по резерву, чек Quick Resto, «Последний визит» из Notion.
      id: "lastVisit",
      header: labels.lastVisit,
      size: 160,
      minSize: 150,
      cell: ({ row }) => {
        const value = formatDateCell(row.original.lastVisitAt);
        return value ? <span className="tabular-nums">{value}</span> : EMPTY;
      },
    },
    {
      id: "regular",
      header: labels.regular,
      size: 130,
      minSize: 110,
      cell: ({ row }) =>
        row.original.regular ? (
          <span
            role="img"
            aria-label="Постоянный гость"
            data-tip="Постоянный гость"
            className="inline-flex text-violet-700 dark:text-violet-400 [&_svg]:size-4"
          >
            <Gem />
          </span>
        ) : (
          EMPTY
        ),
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
      // Дата первой карточки гостя: в CRM или раньше, в прежней базе (Notion, Glide).
      id: "since",
      header: labels.since,
      size: 130,
      minSize: 110,
      cell: ({ row }) => {
        const value = formatDateCell(row.original.since);
        return value ? <span className="tabular-nums">{value}</span> : EMPTY;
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
    {
      id: "visits",
      header: labels.visits,
      size: 110,
      minSize: 100,
      cell: ({ row }) => <GuestVisitsCell g={row.original} />,
    },
    // Меню строки («Связались», «Не беспокоить») — с правом на подробности гостей.
    ...(initial.canDetails ? [guestRowMenuColumn(rowMenu)] : []),
  ];
  const allTable = useReactTable({
    data: data.rows,
    columns,
    state: {
      sorting: st.sorting,
      columnVisibility: { ...st.columnVisibility, name: true, actions: true },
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
  // Вкладка статуса: свои столбцы и их настройка (`stStatus`), сортировка — общая.
  const statusTable = useReactTable({
    data: data.rows,
    columns: statusTabColumns({ canDetails: initial.canDetails, today: data.today, menu: rowMenu }),
    state: {
      sorting: st.sorting,
      columnVisibility: { ...stStatus.columnVisibility, name: true, actions: true },
      columnOrder: stStatus.columnOrder,
      columnSizing: stStatus.columnSizing,
    },
    manualSorting: true,
    manualPagination: true,
    onSortingChange: st.setSorting,
    onColumnVisibilityChange: stStatus.setColumnVisibility,
    onColumnSizingChange: stStatus.setColumnSizing,
    getRowId: (g) => g.id,
    getCoreRowModel: getCoreRowModel(),
  });
  const rowsStatusTab = isGuestStatusTab(dataTab);
  const table = rowsStatusTab ? statusTable : allTable;
  const columnState = rowsStatusTab ? stStatus : st;
  const tableLabels: Record<string, string> = rowsStatusTab ? statusTabLabels : labels;
  // Сортировки вкладки: на вкладке статуса — только её столбцы («по вниманию» — без выбора, это умолчание).
  const tabSortFields: readonly string[] = statusTab ? statusTabSortable : sortFields;
  // Счётчик у заголовка: всего в разделе — на вкладке её число (база без поиска и фильтров).
  const base = archived
    ? baseTotal.archive
    : counts
      ? counts[shownTab]
      : shownTab === "all"
        ? baseTotal.active
        : undefined;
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
                  fields={tabSortFields as SortKey[]}
                  labels={statusTab ? statusTabLabels : labels}
                />
              ),
            }}
            columns={{
              content: (
                <TableColumnManager
                  columns={columnState.columnOrder.flatMap((id) => {
                    const c = table.getColumn(id);
                    return c
                      ? [
                          {
                            id,
                            label: tableLabels[id] ?? id,
                            visible: c.getIsVisible(),
                            canHide: c.getCanHide(),
                          },
                        ]
                      : [];
                  })}
                  onVisibilityChange={(id, v) =>
                    table.getColumn(id)?.toggleVisibility(v)
                  }
                  onMoveColumn={(a, b) =>
                    columnState.setColumnOrder((order) =>
                      arrayMove(order, order.indexOf(a), order.indexOf(b)),
                    )
                  }
                  onReset={columnState.resetColumns}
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
                {data.canConfigure && phoneMatches > 0 && (
                  // Кнопка-счётчик «Совпадения телефона» (только владельцу, пока есть пары).
                  <ToolbarCountButton
                    href="/crm/guests/duplicates"
                    icon={<Combine />}
                    count={phoneMatches}
                    label="Совпадения телефона"
                  />
                )}
                {data.canConfigure && (
                  <TableIconButton
                    label="Настройки гостей"
                    onClick={() => void settings()}
                  >
                    {/* Шестерёнка, а не ползунки: ползунки рядом — «Столбцы». */}
                    <Settings />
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
      {!archived && (
        // Вкладки по статусам (507): пресет фильтра того же списка; числа — по всей живой базе
        // заведения, без поиска и фильтров. На телефоне ряд прокручивается, «Ещё» — всегда на виду.
        <Tabs
          value={tab}
          onValueChange={(v) => changeTab(v as GuestTab)}
          className={cn(tabStyle.tabs, "flex min-w-0 gap-5 shadow-[inset_0_-1px_0_hsl(var(--border))]")}
        >
          <TabsList aria-label="Гости по статусам" className="w-auto min-w-0">
            {tabRow.shown.map((t) => (
              <TabsTrigger key={t} value={t} className="tabular-nums">
                {counts ? `${GUEST_TAB_LABELS[t]} (${counts[t].toLocaleString("ru-RU")})` : GUEST_TAB_LABELS[t]}
              </TabsTrigger>
            ))}
          </TabsList>
          {tabRow.more.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="inline-flex shrink-0 items-center gap-1 rounded-sm px-1 pb-3.5 pt-3 text-[13px] font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:text-foreground"
                >
                  Ещё
                  <ChevronDown className="size-3.5" aria-hidden />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Сейчас здесь никого нет</DropdownMenuLabel>
                {tabRow.more.map((t) => (
                  <DropdownMenuItem key={t} onSelect={() => changeTab(t)} className="max-sm:min-h-10">
                    {GUEST_TAB_LABELS[t]}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </Tabs>
      )}
      {!archived && tabExplanation && (
        // Пороги — действующие у заведения (приходят с числами вкладок); полная справка — «?» в верхней панели.
        <p className="text-sm text-muted-foreground">{tabExplanation}</p>
      )}
      <TableConditions
        label="Условия списка гостей"
        open={filtersOpen}
        hasFilters={hasFilters}
        sorting={st.sorting}
        onSortingChange={changeSorting}
        sortFields={tabSortFields as SortKey[]}
        sortLabels={statusTab ? statusTabLabels : labels}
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
        {(filtersOpen || !!regularFilter) && (
          <TableFilterChip
            label="Постоянный гость"
            value={regularFilter}
            onChange={(v) => {
              setRegularFilter(v as YesNo);
              firstPage();
            }}
            options={[
              { value: "", label: "Все гости" },
              { value: "yes", label: "Постоянные гости" },
              { value: "no", label: "Не постоянные" },
            ]}
          />
        )}
        {(filtersOpen || !!absentFilter) && (
          <TableFilterChip
            label="Давно не был"
            value={absentFilter}
            onChange={(v) => {
              setAbsentFilter(v as GuestAbsent);
              firstPage();
            }}
            options={[
              { value: "", label: "Все гости" },
              { value: "30", label: "30 дней и дольше" },
              { value: "60", label: "60 дней и дольше" },
              { value: "90", label: "90 дней и дольше" },
              { value: "never", label: "Не был ни разу" },
            ]}
          />
        )}
        {data.canDetails && (filtersOpen || !!notesFilter) && (
          <TableFilterChip
            label="Есть заметки"
            value={notesFilter}
            onChange={(v) => {
              setNotesFilter(v as YesNo);
              firstPage();
            }}
            options={[
              { value: "", label: "Все гости" },
              { value: "yes", label: "Есть заметки" },
              { value: "no", label: "Без заметок" },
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
        // Пока идёт запрос (смена вкладки, условия), пустое состояние прежнего ответа приглушено.
        <div aria-busy={loading} className={cn("transition-opacity duration-200", loading && "opacity-60")}>
          {isFiltered ? (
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
          ) : dataTab === "none" ? (
            <EmptyState
              icon={HeartHandshake}
              illustration="empty"
              title="Гостей без визитов нет"
              description="У каждого гостя в базе есть визит в этом заведении — по чеку или резерву"
            />
          ) : dataTab !== "all" ? (
            <EmptyState
              icon={HeartHandshake}
              illustration="empty"
              title={`«${GUEST_TAB_LABELS[dataTab]}» — никого`}
              description="Гости попадают на вкладку сами, по своим визитам в этом заведении"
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
          )}
        </div>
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
              label={archived ? "Гости в архиве" : dataTab === "all" ? "Гости" : GUEST_TAB_LABELS[dataTab]}
              labels={tableLabels}
              onColumnSizingChange={columnState.setColumnSizing}
              sorting={st.sorting}
              onSortingChange={changeSorting}
              sortable={rowsStatusTab ? statusTabSortable : sortFields}
              // Меню строки видно и при горизонтальной прокрутке широкого списка.
              stickyControls={initial.canDetails}
              numeric={rowsStatusTab ? ["visits", "avgCheck"] : ["discount", "checks", "visits"]}
              onRowClick={(row) => router.push(guestHref(row.original.id))}
              // «Тихие» (недавний контакт или «Не беспокоить») стоят внизу вкладки статуса и
              // «Без визитов» — приглушённо.
              rowClassName={
                rowsStatusTab || dataTab === "none"
                  ? (row) => (row.original.quiet ? "text-muted-foreground" : undefined)
                  : undefined
              }
              empty={null}
              mobile={{
                label: "Карточки гостей",
                nameColumn: "name",
                photoColumn: "photo",
                statusColumn: "status",
                actionsPlacement: "header",
                row: (g) => ({
                  media: <GuestAvatar guest={g} />,
                  title: guestName(g),
                  mark: g.regular ? (
                    <Gem role="img" aria-label="Постоянный гость" className="ml-1.5 inline size-4 align-[-3px] text-brand" />
                  ) : null,
                  // Дата справа — последний визит, как в списке чатов.
                  value: g.lastVisitAt ? (
                    <span className="text-[13px] font-normal text-muted-foreground">
                      <span className="sr-only">Последний визит </span>
                      {formatDayMonthShort(g.lastVisitAt)}
                    </span>
                  ) : null,
                  meta: [
                    initial.canDetails && g.phone ? (
                      <a href={`tel:${g.phone}`} className="touch-target whitespace-nowrap">
                        {formatPhoneDisplay(g.phone)}
                      </a>
                    ) : null,
                    // Сортировка по тому, чего в строке нет, читалась бы как случайный порядок.
                    sortedValue(g, sort?.id),
                    g.dnd ? "не беспокоить" : null,
                  ],
                  status: guestStatus(g.status) ? <GuestStatusBadge status={guestStatus(g.status)!} /> : null,
                }),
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
        open={card.open}
        onOpenChange={(o) => {
          if (!o) card.requestClose();
        }}
        title={card.title}
        description={card.description}
        titleLeading={card.titleLeading}
        titleAccessory={card.titleAccessory}
        footer={card.footer}
      >
        {card.body}
      </EditDrawer>
      {card.dialogs}
      {contactActions.dialogs}
      {settingsGuard.dialog}
      <EditDrawer
        open={settingsOpen}
        onOpenChange={settingsOpenChange}
        title="Настройки гостей"
        footer={
          settingsTab === "taste" ? (
            taste && tasteSaved ? (
              <>
                <Button
                  variant="outline"
                  disabled={saving}
                  onClick={() => settingsOpenChange(false)}
                >
                  Отмена
                </Button>
                <Button
                  disabled={saving || !tasteChanged || !tasteValid}
                  onClick={async () => {
                    setSaving(true);
                    try {
                      // Действие возвращает настройку, перечитанную после записи.
                      const next = await saveGuestTaste(
                        initial.venueId,
                        tasteSaved.version,
                        tasteSavePayload(taste),
                      );
                      tasteRequest.current++;
                      setTasteConflict(false);
                      if (next.config) {
                        setTasteSaved(next.config);
                        setTaste(next.config);
                        toast.success("Вкусовые категории сохранены");
                      } else {
                        // Записано, но не перечитано: на экране — то, что ушло в базу.
                        const saved = tasteAfterSave(taste, next.version);
                        setTasteSaved(saved);
                        setTaste(saved);
                        toast.warning("Сохранено, но не удалось обновить экран. Откройте настройки заново");
                      }
                    } catch (e) {
                      const message = e instanceof Error ? e.message : "Не удалось сохранить";
                      if (isTasteConflict(message)) {
                        setTasteConflict(true);
                        toast.error("Вкусовые категории уже изменили в другом окне");
                      } else toast.error(message);
                    } finally {
                      setSaving(false);
                    }
                  }}
                >
                  Сохранить
                </Button>
              </>
            ) : undefined
          ) : config ? (
            <>
              <Button
                variant="outline"
                disabled={saving}
                onClick={() => settingsOpenChange(false)}
              >
                Отмена
              </Button>
              <Button
                disabled={saving || !settingsDirty || !rulesValid}
                onClick={async () => {
                  setSaving(true);
                  try {
                    const before = config.versions[0]?.config ?? defaultGuestRules;
                    // «Историю настроек» пишет база с основанием версии: основание — что поменялось.
                    const reason =
                      describeGuestRulesChange(
                        before,
                        rules,
                        (id) => config.groups.find((g) => g.id === id)?.title ?? `группа ${id}`,
                      ).slice(0, 1000) || "Настройки гостей";
                    await saveGuestRules(
                      initial.venueId,
                      config.versions[0]?.version ?? 0,
                      savedRules(rules),
                      reason,
                    );
                    const c = await guestConfiguration(initial.venueId);
                    setConfig(c);
                    setRules(formRules(c.versions[0]?.config ?? defaultGuestRules, c.statusRules));
                    // Новые пороги пересчитали статусы сразу — список и числа вкладок с ними.
                    void reloadAll();
                    setWatchJob(c.job);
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
                Сохранить
              </Button>
            </>
          ) : undefined
        }
      >
        <Tabs value={settingsTab} onValueChange={(v) => setSettingsTab(v === "taste" ? "taste" : "main")}>
          <ProfileTabsList>
            <TabsTrigger value="main" disabled={saving}>Основные</TabsTrigger>
            <TabsTrigger value="taste" disabled={saving}>Вкусовые категории</TabsTrigger>
          </ProfileTabsList>
          <TabsContent value="main" className="mt-5">
            {config ? (
              <>
                <DrawerSection
                  title="База Quick Resto"
                  description="Имя, телефон, день рождения, группа и скидка гостей приходят из Quick Resto."
                >
                  <div className="space-y-3 rounded-lg border bg-card p-4 text-sm">
                    <div className="space-y-1">
                      <p className="font-medium">
                        {config.checkedAt
                          ? `${countRu(config.rows, "клиент", "клиента", "клиентов")} в базе`
                          : "База ещё не загружена"}
                      </p>
                      <p
                        role="status"
                        aria-live="polite"
                        className={progress?.tone === "error" ? "text-destructive" : "text-muted-foreground"}
                      >
                        {progress?.text ??
                          (config.checkedAt
                            ? `Обновлено ${dateTime(config.checkedAt, config.timezone)}`
                            : "Нажмите «Обновить базу», чтобы загрузить клиентов.")}
                      </p>
                    </div>
                    {qrLines.length > 0 && (
                      <ul className="space-y-0.5 text-muted-foreground">
                        {qrLines.map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ul>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="outline"
                      disabled={saving || guestReadLive(config.job)}
                      onClick={async () => {
                        setSaving(true);
                        try {
                          await readGuests(initial.venueId);
                        } catch (e) {
                          toast.error(
                            e instanceof Error ? e.message : "Не удалось запустить",
                          );
                          setSaving(false);
                          return;
                        }
                        // Задание уже в очереди: дальше — только его состояние. Не прочиталось —
                        // это не сбой запуска: слежение начинается с «в очереди», опрос уточнит.
                        toast.success("Обновление запущено");
                        try {
                          applyJob(await guestConfiguration(initial.venueId));
                        } catch {
                          const fallback: GuestConfiguration["job"] = {
                            state: "pending",
                            phase: "first",
                            cursor: 0,
                            error: null,
                            queuedAt: new Date().toISOString(),
                            started: false,
                            read: null,
                            total: null,
                            saving: null,
                            retryAt: null,
                            finishedAt: null,
                          };
                          setWatchJob((old) => (guestReadLive(old) ? old : fallback));
                          setConfig((old) => (old && !guestReadLive(old.job) ? { ...old, job: fallback } : old));
                        } finally {
                          setSaving(false);
                        }
                      }}
                    >
                      <RefreshCw className="size-4" />
                      Обновить базу
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() =>
                        void guestConfiguration(initial.venueId)
                          .then((next) => {
                            applyJob(next);
                            void refresh(filters);
                          })
                          .catch(() => toast.error("Не удалось проверить обновление"))
                      }
                    >
                      Проверить
                    </Button>
                    </div>
                  </div>
                </DrawerSection>
                <GuestRulesForm rules={rules} onChange={setRules} groups={config.groups} />
                {config.versions.length > 0 && (
                  <DrawerSection title="История настроек">
                    <DrawerTimeline>
                      {config.versions.map((v, index) => (
                        <DrawerTimelineItem
                          key={v.id}
                          last={index === config.versions.length - 1}
                          avatar={<DrawerAvatar name={v.actor_name} />}
                          title={`Версия ${v.version}`}
                          meta={`${v.actor_name} · ${dateTime(v.created_at, config.timezone)}`}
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
          </TabsContent>
          <TabsContent value="taste" className="mt-5">
            {taste && tasteConflict && (
              <div
                role="alert"
                className="mb-5 flex flex-col gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="space-y-1">
                  <p>
                    Вкусовые категории уже изменили в другом окне, ваши правки не сохранены. Загрузите
                    актуальные: правки в форме сбросятся
                  </p>
                  {tasteError && <p className="text-destructive">{tasteError}</p>}
                </div>
                <Button
                  variant="outline"
                  className="shrink-0"
                  disabled={saving}
                  onClick={() => void loadTaste()}
                >
                  Загрузить актуальное
                </Button>
              </div>
            )}
            {taste ? (
              <GuestTasteForm
                config={taste}
                onChange={(f) => setTaste((t) => (t ? f(t) : t))}
                disabled={saving}
              />
            ) : tasteError ? (
              <div role="alert" className="space-y-3 text-sm">
                <p className="text-destructive">{tasteError}</p>
                <Button variant="outline" onClick={() => void loadTaste()}>
                  Повторить
                </Button>
              </div>
            ) : (
              <SettingsSkeleton />
            )}
          </TabsContent>
        </Tabs>
      </EditDrawer>
    </PageFrame>
  );
}
