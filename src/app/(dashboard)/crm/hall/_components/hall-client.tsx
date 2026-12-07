"use client";

/**
 * Экран «Зал» (/crm/hall) — оболочка, в которую встраиваются виды и панели.
 *
 * Состояние держит `HallClient` и раздаёт через `HallContext`; дочерние
 * компоненты читают его `useHall()` (`./hall-context`):
 *
 * - `day`, `nowMin`, `today`, `loading`, `stale`, `refresh()`, `apply(result)` —
 *   из `useHallDay` (`src/lib/hall/use-hall-day.ts`): день с сервера, «сейчас»
 *   в минутах рабочего дня (тикает от времени сервера), живое обновление.
 *   Команду брони отдавайте через `apply`: `await hall.apply(await
 *   reservationCommand(...))` вернёт данные или бросит ошибку с русским
 *   текстом, а день перечитается сам.
 * - `scope` — столы и брони выбранного зала; виды рисуют только его.
 * - `view` / `setView`, `hallIds` / `setHallIds`, `date` / `setDate` — состояние
 *   экрана, повторённое в адресе (`?view=cards|list|timeline|calendar&hall=<id>,<id>&date=
 *   YYYY-MM-DD`) без перезагрузки; запись ждёт конца серверных действий (см.
 *   комментарий у `nav`). Без `date` экран показывает «сегодня» и сам переходит на новый
 *   рабочий день. Выбор залов и `columns` (столов в ряд) ещё и запоминаются в
 *   cookie (`src/lib/hall/view-prefs.ts`): без `hall` в адресе — залы из прошлого раза.
 * - `finderOpen`, `finder`, `setFinder` — «Подобрать стол»: панель под шапкой
 *   (`TableFinder`); `fits` — итог `fitsTable` по столам зала (null — панель
 *   закрыта): виды подсвечивают подходящие столы и гасят остальные.
 * - `booking`, `openBooking(prefill)`, `closeBooking()` — «Новая бронь»
 *   (`BookingDrawer`, четыре шага); `?create=reservation` (палитра ⌘K;
 *   с `&guest=<id>` — для гостя) открывает её и убирается из адреса. Таймлайн и карточка стола
 *   открывают её со столом и временем (`{ tableIds, startMin }` — минуты дня
 *   на экране), карточка гостя — с найденным гостем (`{ guest }`: шаг «Гость»
 *   пропускается). Из прошедшего дня бронь открывается на сегодня.
 * - `isToday` / `isPast` — на экране сегодняшний / прошедший рабочий день; в
 *   прошедшем дне виды не сажают и не предлагают бронь — только закрыть
 *   оставшееся (неявка, отмена, «Закрыть стол» со временем ухода). Если в
 *   прошлых днях осталось незакрытое (`day.unclosed`), сегодняшний экран на
 *   широком экране показывает строку с переходом на самый ранний такой день.
 * - `selectedReservationId`, `selectReservation(id | null)` — бронь, выбранная
 *   карточкой стола, строкой «Резервов» или плашкой «Таймлайна»: по ней
 *   открыта мини-карточка брони (`ReservationDrawer`); бронь, пропавшая из
 *   дня (другой день, удалена), сбрасывается сама и закрывает карточку.
 *
 * Тела видов — `HallViewSlot` с `data-testid="hall-view-<view>"`: «Столы»,
 * «Резервы» и «Таймлайн» подставляются туда; панель подбора — под шапкой,
 * окна броней — в конце дерева, внутри `HallContext.Provider`.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { LayoutGrid } from "lucide-react";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { OfflineBanner } from "@/components/shared/workstation/offline-banner";
import { useWorkstationMode } from "@/components/shared/workstation/workstation-mode";
import { ExpandPanel, OverviewToggle, TabsRow, useOverviewOpen } from "@/components/shared/overview-toggle";
import { PageFrame } from "@/components/shared/page-frame";
import tabStyle from "@/components/shared/workspace-tabs.module.css";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { dayOccupancy, type GuestHit, type HallDay } from "@/lib/hall/map";
import { formatDayMonth } from "@/lib/format/date";
import { anyLayerOpen, isEditableTarget } from "@/lib/dom/editable-target";
import { dayLabel, LAST_START_MIN } from "@/lib/hall/booking";
import { hallScope } from "@/lib/hall/overview";
import { tableOrders } from "@/lib/hall/open-orders";
import { createUrlQueue, onUrlChange, type ParamsPatch } from "@/lib/hall/action-gate";
import { fitsTable } from "@/lib/hall/status";
import { soonFree, tableCard } from "@/lib/hall/card";
import { useHallDay, useHallUpdatedAt } from "@/lib/hall/use-hall-day";
import type { ValueStore } from "@/lib/hall/value-store";
import {
  HALL_CARD_COOKIE, HALL_COLUMNS_COOKIE, HALL_DONE_COOKIE, formatHallIds, hallHallsCookieName, normalizeHallIds, parseHallIds, writePrefCookie,
  type HallCardVariant, type HallColumns,
} from "@/lib/hall/view-prefs";
import { APP_NAVIGATE_EVENT } from "@/hooks/use-app-router";
import { useExitValue } from "@/hooks/use-exit-value";
import { toast } from "sonner";
import { addDays, validDate } from "@/lib/sales/time";
import { OVERVIEW_KEYS } from "@/lib/ui/overview-pref";
import { cn } from "@/lib/utils";
import { peekRestoredDraft, takeRestoredDraft, useRestoredDraft } from "@/lib/deploy/client";
import { DoneToggle } from "./done-toggle";
import {
  HALL_VIEWS, HallContext, type BookingPrefill, type FinderQuery, type HallContextValue, type HallView, type ReservationIntent, type TableFit,
} from "./hall-context";
import { BOOKING_DRAFT_FORM, BookingDrawer, type BookingDraft } from "./booking-drawer";
import { EDIT_DRAFT_FORM, type EditDraft } from "./reservation-edit";
import { periodRows } from "@/lib/hall/period-rows";
import { doneCount, listVisible } from "@/lib/hall/reservations";
import { normalizePeriod, shiftPeriod, type HallPeriod } from "@/lib/hall/period";
import { actionGate } from "./hall-actions";
import { CASH_ROW_PREFIX, cashRows, cashSeatings } from "@/lib/hall/cash-seating";
import { CASH_DRAFT_FORM, CashSeatingPanel, type CashDraft } from "./cash-seating-panel";
import { DeleteReservationDialog, type DeleteTarget } from "./delete-reservation-dialog";
import type { HallDayReservation } from "@/lib/hall/map";
import type { HallTable } from "@/lib/hall/types";
import { useHallPeriod } from "./use-hall-period";
import { HallHeader } from "./hall-header";
import { HallOverview } from "./hall-overview";
import { ReservationDrawer } from "./reservation-drawer";
import { TableFinder } from "./table-finder";
import { ReservationsView } from "./reservations-view";
import { TablesView } from "./tables-view";
import { TimelineView } from "./timeline-view";
import { isWideScreen, useWideScreen } from "./use-reservation-actions";

/** Текущий адрес с изменёнными параметрами. */
function withParams(patch: ParamsPatch): URL {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  return url;
}

type Nav = { view: HallView; hall: string[] | null; date: string | null; period: HallPeriod | null };
/**
 * Без `hall` в адресе — залы, выбранные в прошлый раз (`saved`). Старая ссылка на вкладку
 * «Неделя / Месяц» (`view=calendar`) открывает «Список».
 */
const navFrom = (
  view: string | null, hall: string | null, date: string | null, saved: string[] | null, from: string | null, to: string | null,
): Nav => ({
  view: view === "calendar" ? "list" : HALL_VIEWS.includes(view as HallView) ? (view as HallView) : "cards",
  hall: hall === null ? saved : parseHallIds(hall),
  date: date && validDate(date) ? date : null,
  period: normalizePeriod(from, to),
});

export function HallClient({
  initial,
  venueId,
  initialOverviewOpen,
  initialHallIds,
  initialColumns,
  initialCardVariant,
  initialShowDone,
  canEditTables,
  canViewGuests,
  canDelete,
  bookingGuest,
}: {
  initial: HallDay;
  venueId: string;
  initialOverviewOpen?: boolean;
  /** Залы, выбранные в этом браузере в прошлый раз (cookie); null — все. */
  initialHallIds: string[] | null;
  /** Столов в ряд, выбранных в этом браузере (cookie); null — по ширине экрана. */
  initialColumns: HallColumns;
  /** Вид карточки стола из cookie: «Классика» или «Акцент». */
  initialCardVariant: HallCardVariant;
  /** «Список»: показывать завершённые и отменённые (cookie). */
  initialShowDone: boolean;
  canEditTables: boolean;
  canViewGuests: boolean;
  canDelete: boolean;
  /**
   * Гость для `?create=reservation&guest=<id>`, найденный сервером: панель
   * брони открывается сразу на «Когда»; `"missing"` — по ссылке гостя нет.
   */
  bookingGuest?: GuestHit | "missing";
}) {
  const params = useSearchParams();
  const viewParam = params.get("view");
  const hallParam = params.get("hall");
  const dateParam = params.get("date");
  const fromParam = params.get("from");
  const toParam = params.get("to");
  // Вид, зал и день — состояние экрана (переключается сразу), повторённое в адресе.
  //
  // Адрес пишем обычным `history.replaceState(null, "", url)`: Next 15 сам
  // подхватывает его (ACTION_RESTORE), и `useSearchParams` / `router.refresh`
  // видят новый адрес. Но RESTORE делит очередь с серверными действиями и
  // переходами и отбрасывает незавершённое: ответ брони «в полёте» придёт, а её
  // обновление разметки — нет; совпавший переход не случится вовсе.
  // Поэтому (`createUrlQueue`, `src/lib/hall/action-gate.ts`):
  // - действий в полёте нет — пишем сразу, в том же обработчике;
  // - есть — запись ждёт их конца. Ожидающая запись сбрасывается при уходе со
  //   страницы, «Назад», переходе снаружи, клике по ссылке внутри приложения,
  //   программном переходе из общих элементов (`app:navigate`, `useAppRouter`:
  //   сайдбар, палитра, колокольчик, переключатель заведения) и `pagehide`: она не должна совпасть
  //   с переходом (RESTORE отбросил бы и его).
  const savedHalls = useRef(initialHallIds);
  const [nav, setNav] = useState<Nav>(() => navFrom(viewParam, hallParam, dateParam, savedHalls.current, fromParam, toParam));
  const lastWritten = useRef<string | null>(null);
  const [urlQueue] = useState(() =>
    createUrlQueue(actionGate, () => window.location.pathname, (patch) => {
      const url = withParams(patch);
      lastWritten.current = url.searchParams.toString();
      window.history.replaceState(null, "", url);
    }),
  );
  useEffect(() => {
    const drop = () => urlQueue.cancel();
    // Клик, после которого Next перейдёт по ссылке внутри приложения.
    const onClick = (e: MouseEvent) => {
      if (!urlQueue.pending() || e.defaultPrevented || e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      // Только якорь на этой же странице — не переход.
      if (url.pathname === window.location.pathname && url.search === window.location.search && url.hash) return;
      drop();
    };
    window.addEventListener("popstate", drop);
    window.addEventListener("pagehide", drop);
    window.addEventListener(APP_NAVIGATE_EVENT, drop);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("popstate", drop);
      window.removeEventListener("pagehide", drop);
      window.removeEventListener(APP_NAVIGATE_EVENT, drop);
      document.removeEventListener("click", onClick, true);
      drop();
    };
  }, [urlQueue]);
  // Адрес Next сменился. Эхо нашей же записи при ещё одной ожидающей — пропускаем
  // (хостес уже выбрала дальше); иначе это переход снаружи: он главнее ожидающей записи.
  const search = params.toString();
  useEffect(() => {
    const next = onUrlChange(urlQueue.pending(), search, lastWritten.current);
    if (next === "ignore") return;
    if (next === "cancel-and-adopt") urlQueue.cancel();
    setNav(navFrom(viewParam, hallParam, dateParam, savedHalls.current, fromParam, toParam));
  }, [search, viewParam, hallParam, dateParam, fromParam, toParam, urlQueue]);
  const writeParams = urlQueue.schedule;

  const { date } = nav;
  const live = useHallDay(initial, date, venueId, useWorkstationMode());
  const { today, venueChanged, offline } = live;
  // Заведение сменили в другой вкладке или у станции нет связи: показываем
  // прежний день (без связи — из снимка), команды закрыты.
  const day = useMemo(
    () => (venueChanged || offline ? { ...live.day, canManage: false, canCancel: false } : live.day),
    [venueChanged, offline, live.day],
  );

  const view = nav.view;
  const halls = day.halls;
  const hallIds = useMemo(() => normalizeHallIds(nav.hall, halls), [nav.hall, halls]);

  const setView = useCallback((next: HallView) => {
    setNav((n) => ({ ...n, view: next }));
    writeParams({ view: next === "cards" ? null : next });
  }, [writeParams]);
  const setHallIds = useCallback((next: string[] | null) => {
    const value = normalizeHallIds(next, halls);
    savedHalls.current = value;
    writePrefCookie(hallHallsCookieName(venueId), formatHallIds(value));
    setNav((n) => ({ ...n, hall: value }));
    writeParams({ hall: formatHallIds(value) });
  }, [halls, venueId, writeParams]);
  const [columns, setColumnsState] = useState<HallColumns>(initialColumns);
  const setColumns = useCallback((next: HallColumns) => {
    writePrefCookie(HALL_COLUMNS_COOKIE, next === null ? null : String(next));
    setColumnsState(next);
  }, []);
  const [fitColumns, setFitColumns] = useState<number | null>(null);
  // Подсветка стола после действия (общая для всех видов и мини-карточки).
  const [flash, setFlash] = useState<HallContextValue["flash"]>(null);
  const flashTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(flashTimer.current), []);
  const flashTable = useCallback((tableId: string, tone: "brand" | "success" = "brand") => {
    window.clearTimeout(flashTimer.current);
    setFlash({ tableId, tone });
    flashTimer.current = window.setTimeout(() => setFlash(null), 1400);
  }, []);
  const [showDone, setShowDoneState] = useState(initialShowDone);
  const setShowDone = useCallback((next: boolean) => {
    writePrefCookie(HALL_DONE_COOKIE, next ? "1" : null);
    setShowDoneState(next);
  }, []);
  const [cardVariant, setCardVariantState] = useState<HallCardVariant>(initialCardVariant);
  const setCardVariant = useCallback((next: HallCardVariant) => {
    writePrefCookie(HALL_CARD_COOKIE, next);
    setCardVariantState(next);
  }, []);
  // Перейти на день, не трогая период «Списка» (резерв другой даты периода открывают в его дне).
  const goToDay = useCallback((next: string | null) => {
    const value = next === null || next === today ? null : next;
    setNav((n) => ({ ...n, date: value }));
    writeParams({ date: value });
  }, [today, writeParams]);
  // Выбрать день: период, если был, закрывается — на экране один день.
  const setDate = useCallback((next: string | null) => {
    const value = next === null || next === today ? null : next;
    setNav((n) => ({ ...n, date: value, period: null }));
    writeParams({ date: value, from: null, to: null });
  }, [today, writeParams]);
  const setPeriod = useCallback((next: HallPeriod | null) => {
    if (next === null || next.from === next.to) {
      setDate(next ? next.from : null);
      return;
    }
    setNav((n) => ({ ...n, period: next }));
    writeParams({ from: next.from, to: next.to });
  }, [setDate, writeParams]);
  // Период — только в «Списке»; в остальных видах на экране день.
  const period = nav.view === "list" ? nav.period : null;
  const periodState = useHallPeriod(period, live.rangeRevision);

  const [overviewOpen, setOverviewOpen] = useOverviewOpen(OVERVIEW_KEYS.hall, initialOverviewOpen, false);
  const [finderOpen, setFinderOpenState] = useState(false);
  const [finder, setFinderState] = useState<FinderQuery>({
    startMin: Math.ceil(initial.nowMin / 30) * 30, durationMin: 180, partySize: 4, console: false, vip: false, soonFree: false,
  });
  const { nowMin } = live;
  const setFinderOpen = useCallback((open: boolean) => {
    // Каждое открытие начинается с ближайшего получаса.
    if (open) setFinderState((q) => ({ ...q, startMin: Math.max(q.startMin, Math.ceil(nowMin / 30) * 30) }));
    setFinderOpenState(open);
  }, [nowMin]);
  const setFinder = useCallback((patch: Partial<FinderQuery>) => setFinderState((q) => ({ ...q, ...patch })), []);

  const [booking, setBooking] = useState<BookingPrefill | null>(null);
  // Каждое открытие — новая панель с чистой формой (key), закрытая доигрывает уход.
  const [bookingSeq, setBookingSeq] = useState(0);
  const openBooking = useCallback((prefill: BookingPrefill = {}) => {
    setBookingSeq((n) => n + 1);
    setBooking({ ...prefill });
  }, []);
  const closeBooking = useCallback(() => setBooking(null), []);
  const shownBooking = useExitValue(booking);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Каждое открытие мини-карточки — с чистого просмотра (key), закрытая доигрывает уход.
  const [selectSeq, setSelectSeq] = useState(0);
  // Шаг, с которым открыть мини-карточку (меню действий); живёт до следующего выбора.
  const [selectIntent, setSelectIntent] = useState<ReservationIntent | undefined>(undefined);
  // Резерв, который открывают или над которым действуют в другом дне: гость прошлого дня
  // (`carryOver`, стол закрывают в том дне со временем ухода) или резерв другой даты периода
  // «Списка». Экран переходит в тот день и выполняет `run`, когда он загрузится.
  const [pendingRun, setPendingRun] = useState<{
    id: string; date: string; run: (r: HallDayReservation, tables: HallTable[]) => void;
  } | null>(null);
  const carryOver = day.carryOver;
  const openOnDay = useCallback((id: string, target: string, run: (r: HallDayReservation, tables: HallTable[]) => void) => {
    setPendingRun({ id, date: target, run });
    goToDay(target);
  }, [goToDay]);
  const [cashTable, setCashTable] = useState<string | null>(null);
  const [cashSeq, setCashSeq] = useState(0);
  // «Пересадить» и «Закрыть стол» из меню — панель сразу на этом действии.
  const [cashIntent, setCashIntent] = useState<"move" | "finish" | "add" | undefined>(undefined);
  const openCash = useCallback((tableId: string, intent?: "move" | "finish" | "add") => {
    setCashIntent(intent);
    setSelectedId(null);
    setCashSeq((n) => n + 1);
    setCashTable(tableId);
  }, []);
  const closeCash = useCallback(() => setCashTable(null), []);
  const shownCash = useExitValue(cashTable);
  const selectReservation = useCallback((id: string | null, intent?: ReservationIntent, rowDate?: string) => {
    // Посадка по кассе ещё не записана — вместо мини-карточки резерва своя панель.
    if (id?.startsWith(CASH_ROW_PREFIX)) {
      openCash(id.slice(CASH_ROW_PREFIX.length), intent === "move" ? "move" : undefined);
      return;
    }
    setSelectIntent(intent);
    const open = (reservationId: string) => () => {
      setSelectSeq((n) => n + 1);
      setSelectedId(reservationId);
    };
    const carried = id === null ? undefined : carryOver.find((r) => r.id === id);
    if (id !== null && carried?.carriedFrom) {
      openOnDay(id, carried.carriedFrom, open(id));
      return;
    }
    if (id !== null && rowDate && rowDate !== day.businessDate && !day.reservations.some((r) => r.id === id)) {
      openOnDay(id, rowDate, open(id));
      return;
    }
    if (id !== null) setSelectSeq((n) => n + 1);
    setSelectedId(id);
  }, [openCash, carryOver, openOnDay, day.businessDate, day.reservations]);
  // «Разместить ещё гостей» из мини-карточки: окно посадки живёт в виде «Столы».
  const [seatRequest, setSeatRequest] = useState<string | null>(null);
  const requestSeat = useCallback((tableId: string | null) => {
    setSeatRequest(tableId);
    if (!tableId) return;
    setSelectedId(null);
    setView("cards");
  }, [setView]);
  const runOnDay = useCallback((rowDate: string, id: string, run: (r: HallDayReservation, tables: HallTable[]) => void) => {
    const here = day.businessDate === rowDate && !live.loading ? day.reservations.find((r) => r.id === id) : undefined;
    if (here) {
      run(here, here.tableIds.flatMap((tid) => day.tables.filter((t) => t.id === tid)));
      return;
    }
    openOnDay(id, rowDate, run);
  }, [day.businessDate, day.reservations, day.tables, live.loading, openOnDay]);
  useEffect(() => {
    if (!pendingRun) return;
    // Хостес ушла на другой день раньше, чем тот загрузился, или день не загрузился —
    // действие забывается: иначе оно сработало бы само при следующем заходе в тот день.
    // (Состояние экрана — уйдёт и вместе с ним при уходе со страницы.)
    if ((date ?? today) !== pendingRun.date || (!live.loading && day.businessDate !== pendingRun.date)) {
      setPendingRun(null);
      return;
    }
    if (live.loading) return;
    setPendingRun(null);
    const found = day.reservations.find((r) => r.id === pendingRun.id);
    if (found) pendingRun.run(found, found.tableIds.flatMap((tid) => day.tables.filter((t) => t.id === tid)));
  }, [pendingRun, date, today, live.loading, day.businessDate, day.reservations, day.tables]);
  const selectedReservationId = selectedId && day.reservations.some((r) => r.id === selectedId) ? selectedId : null;
  // Бронь ушла из дня (перенесли на другой день, удалили) — выбор снимается совсем:
  // иначе карточка открылась бы сама, когда хостес перейдёт на тот день.
  useEffect(() => {
    if (selectedId !== null && selectedReservationId === null && !live.loading) setSelectedId(null);
  }, [selectedId, selectedReservationId, live.loading]);
  const shownReservation = useExitValue(selectedReservationId);
  const closeReservation = useCallback(() => setSelectedId(null), []);

  // «Новая бронь» из палитры ⌘K: /crm/hall?create=reservation — открыть панель
  // и убрать параметр из адреса (и когда экран уже открыт). `&guest=<id>` —
  // бронь для гостя (карточка гостя): его нашёл сервер (`bookingGuest`), шаг
  // «Гость» пропускается; панель при открытии серверных действий не вызывает.
  const createRequested = params.get("create") === "reservation";
  const canManage = day.canManage;
  const noTablesForBooking = day.tables.length === 0;
  useEffect(() => {
    if (!createRequested) return;
    writeParams({ create: null, guest: null });
    if (!canManage) return;
    if (noTablesForBooking) {
      toast.info("В заведении пока нет столов — заведите их в карточке заведения, во вкладке «Столы»");
      return;
    }
    // Тот же порог, что у кнопок «Новая бронь»: на телефоне «Зал» — только просмотр.
    if (!isWideScreen()) {
      toast.info("Резерв создаётся на планшете или компьютере — на телефоне «Резервы» только для просмотра");
      return;
    }
    if (bookingGuest === "missing") openBooking({ guestNotFound: true });
    else openBooking(bookingGuest ? { guest: bookingGuest } : {});
  }, [createRequested, bookingGuest, canManage, noTablesForBooking, openBooking, writeParams]);

  // Страница перезагрузилась на новую версию приложения с открытой формой (безопасная
  // выкатка, src/lib/deploy/client.ts): «Новый резерв» и «Изменить» открываются с
  // черновиком и плашкой «Приложение обновилось…». Сохраняет хостес — сама.
  const [restoredBooking, dropRestoredBooking] = useRestoredDraft<BookingDraft>(BOOKING_DRAFT_FORM);
  useEffect(() => {
    if (!restoredBooking) return;
    dropRestoredBooking();
    if (canManage && isWideScreen()) openBooking({ draft: restoredBooking });
  }, [restoredBooking, dropRestoredBooking, canManage, openBooking]);
  const restoreEditChecked = useRef(false);
  const restoreCashChecked = useRef(false);
  useEffect(() => {
    // Чеки есть только у сегодняшнего дня — черновик ждёт его.
    if (restoreCashChecked.current || live.loading || day.businessDate !== today) return;
    restoreCashChecked.current = true;
    const d = peekRestoredDraft<CashDraft>(CASH_DRAFT_FORM);
    if (!d) return;
    if (canManage && isWideScreen()) openCash(d.tableId);
    else takeRestoredDraft(CASH_DRAFT_FORM);
  }, [live.loading, day.businessDate, today, canManage, openCash]);

  // Резерв по ссылке с главной станции: /crm/hall?reservation=<id>&date=<день> —
  // открыть его мини-карточку, когда день загружен, и убрать параметр из адреса.
  // Резерва в дне нет (отменили, перенесли) — просто убрать параметр.
  // Сегодняшняя дата из ссылки тоже уходит: экран и дальше идёт за «сегодня».
  const reservationRequested = params.get("reservation");
  const dayReservations = day.reservations;
  const handledReservation = useRef<string | null>(null);
  useEffect(() => {
    if (!reservationRequested || live.loading || handledReservation.current === reservationRequested) return;
    handledReservation.current = reservationRequested;
    writeParams({ reservation: null });
    if (dateParam === today) setDate(null);
    if (dayReservations.some((r) => r.id === reservationRequested)) selectReservation(reservationRequested);
  }, [reservationRequested, live.loading, dayReservations, dateParam, today, setDate, selectReservation, writeParams]);
  // Правка резерва из черновика — когда день загружен; черновик забирает сама правка (`begin`).
  useEffect(() => {
    if (restoreEditChecked.current || live.loading) return;
    restoreEditChecked.current = true;
    const d = peekRestoredDraft<EditDraft>(EDIT_DRAFT_FORM);
    if (d && canManage && isWideScreen() && dayReservations.some((r) => r.id === d.reservationId)) {
      selectReservation(d.reservationId, "edit");
    }
  }, [live.loading, canManage, dayReservations, selectReservation]);

  const scope = useMemo(() => ({
    ...hallScope(day.tables, day.reservations, hallIds),
    carryOver: hallScope(day.tables, day.carryOver, hallIds).reservations,
  }), [day.tables, day.reservations, day.carryOver, hallIds]);
  // «Это он?» и посадки по кассе (только сегодня): пока не ответили, стол остаётся ждущим резервом.
  const { matches, held } = useMemo(() => {
    const matches = new Map<string, { orderId: number; openedMin: number | null }>();
    const held = new Set<string>();
    for (const m of day.matches ?? []) {
      const r = day.reservations.find((x) => x.id === m.reservationId && x.state === "booked");
      if (!r) continue;
      const order = day.openOrders.find((o) => o.orderId === m.orderId);
      matches.set(r.id, { orderId: m.orderId, openedMin: order?.openedMin ?? null });
      // Мероприятие: пока не ответили, ни один его стол не показывается отдельной посадкой.
      if (order) r.tableIds.forEach((id) => held.add(id));
    }
    return { matches, held };
  }, [day.matches, day.reservations, day.openOrders]);
  const allCash = useMemo(() => {
    // Копия дня из кэша соседних дней приходит без «Это он?» — ждём свежую, чтобы не мигало.
    if (day.matches === undefined) return [];
    const rs = dayOccupancy(day);
    return cashRows(cashSeatings(day.openOrders, rs, held, day.businessDate === today, day.dayStartHour * 60), rs, nowMin);
  }, [day, held, today, nowMin]);
  const cash = useMemo(() => {
    const shown = new Set(scope.tables.map((t) => t.id));
    return allCash.filter((r) => shown.has(r.tableIds[0]));
  }, [allCash, scope.tables]);
  // «Список (N)»: за период — число резервов периода (пока он не загружен — без числа).
  // Те же строки считает переключатель «Завершены и отмены (N)».
  const listAll = useMemo(() => {
    if (!period) return [...scope.reservations, ...cash];
    if (!periodState.ready) return null;
    const rows = periodRows(periodState.data, day, period, hallIds);
    return period.from <= today && today <= period.to ? [...rows, ...cash] : rows;
  }, [period, periodState.ready, periodState.data, day, hallIds, scope.reservations, cash, today]);
  const listCount = listAll === null ? null : listVisible(listAll, showDone).length;
  // Пока грузится период, переключатель держит прежнее число — не мигает при листании.
  const lastDone = useRef(0);
  if (listAll !== null) lastDone.current = doneCount(listAll);
  const hiddenDone = lastDone.current;

  // Занятость столов — брони дня и гости прошлых дней, чей стол не закрыли (только сегодня).
  const occupancy = useMemo(() => dayOccupancy(day), [day]);
  // «Занят по кассе»: открытые заказы Quick Resto по столам (их отдаёт только сегодняшний день).
  const cashier = useMemo(() => tableOrders(day.openOrders), [day.openOrders]);

  // «Подобрать стол»: итог по столам зала для всех видов; закрытая панель — null.
  const fits = useMemo<ReadonlyMap<string, TableFit> | null>(() => {
    if (!finderOpen) return null;
    // «Скоро освободятся»: только сидящие, у кого до конца резерва ≤ 30 минут.
    // Только сегодня: на другой день переключатель скрыт, и подбор идёт обычный.
    if (finder.soonFree && day.businessDate === today) {
      return new Map(scope.tables.map((t) => [t.id, soonFree(tableCard(t, occupancy, nowMin, true))
        ? { ok: true as const, nextStartMin: null }
        : { ok: false as const, reason: "busy" as const }]));
    }
    // Сегодня после последнего времени прихода подбирать нечего — столы не подсвечиваются.
    if (day.businessDate === today && Math.ceil(nowMin / 30) * 30 > LAST_START_MIN) return null;
    return new Map(scope.tables.map((t) => [t.id, fitsTable(t, occupancy, { ...finder, nowMin })]));
  }, [finderOpen, scope.tables, occupancy, finder, nowMin, day.businessDate, today]);

  // «Удалить резерв» (право удалять резервы, по умолчанию — владелец): окно с тем, что уйдёт
  // вместе с резервом (`DeleteReservationDialog`).
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null);
  const removeReservation = useCallback((r: HallDayReservation, tables: HallTable[]) => setDeleting({ r, tables }), []);

  const ctx = useMemo<HallContextValue>(() => ({
    ...live, day, venueId, canEditTables, canViewGuests, canDelete: canDelete && !venueChanged && !offline, removeReservation, manageBlockedOffline: offline && live.day.canManage,
    date, setDate, isToday: day.businessDate === today, isPast: day.businessDate < today,
    view, setView, hallIds, setHallIds, columns, setColumns, fitColumns, setFitColumns, cardVariant, setCardVariant, showDone, setShowDone, period, setPeriod, periodState, runOnDay, scope, occupancy, cashier, cash, matches, openCash,
    finderOpen, setFinderOpen, finder, setFinder, fits,
    booking, openBooking, closeBooking,
    selectedReservationId, selectReservation, flash, flashTable, seatRequest, requestSeat,
  }), [
    live, day, venueId, canEditTables, canViewGuests, canDelete, removeReservation, venueChanged, offline, date, setDate, today, view, setView, hallIds, setHallIds, columns, setColumns, fitColumns, cardVariant, setCardVariant, showDone, setShowDone, period, setPeriod, periodState, runOnDay, scope, occupancy, cashier, cash, matches, openCash,
    finderOpen, setFinderOpen, finder, setFinder, fits, booking, openBooking, closeBooking,
    selectedReservationId, selectReservation, flash, flashTable, seatRequest, requestSeat,
  ]);

  const noTables = day.tables.length === 0;
  const wide = useWideScreen();

  // Горячие клавиши хостес (справка — Shift+?, `src/lib/hotkeys.ts`). По коду клавиши,
  // а не символу: работают и в русской раскладке. Не мешают вводу и открытым окнам.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const t = e.target instanceof HTMLElement ? e.target : null;
      if (isEditableTarget(t) || anyLayerOpen()) return;
      const shown = date ?? today;
      switch (e.code) {
        case "KeyN":
          if (!canManage || noTables || !wide) return;
          openBooking();
          break;
        case "ArrowLeft":
        case "ArrowRight":
          // Стрелки внутри вкладок, переключателей и прокручиваемой ленты — их собственные.
          if (t?.closest("[role='tab'], [role='radio'], [role='radiogroup'], [role='slider'], [role='tablist'], [data-hall-scroll]")) return;
          // В «Списке» за период — на неделю, месяц или столько же дней, как стрелки шапки.
          if (period) setPeriod(shiftPeriod(period, e.code === "ArrowLeft" ? -1 : 1));
          else setDate(addDays(shown, e.code === "ArrowLeft" ? -1 : 1));
          break;
        case "KeyT":
          setDate(null);
          break;
        case "KeyF":
          if (noTables || !wide) return;
          setFinderOpen(!finderOpen);
          break;
        case "Digit1":
          setView("cards");
          break;
        case "Digit2":
          setView("list");
          break;
        case "Digit3":
          setView("timeline");
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [date, today, canManage, noTables, wide, openBooking, setDate, finderOpen, setFinderOpen, setView, view, period, setPeriod]);
  // Строку видят только те, кто может закрыть оставшееся (база отдаёт её по правам), и только с действиями.
  const unclosed = day.businessDate === today && wide && !venueChanged && !offline ? day.unclosed : null;

  return (
    <HallContext.Provider value={ctx}>
      <Breadcrumbs items={[{ label: "CRM" }, { label: "Резервы" }]} />
      <PageFrame>
        <HallHeader />
        {!noTables && (
          <ExpandPanel id="hall-finder" open={finderOpen} className="mt-4">
            <TableFinder />
          </ExpandPanel>
        )}
        {venueChanged && (
          <div
            role="alert"
            className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm"
          >
            <span>Заведение сменилось — обновите страницу. Пока на экране прежний зал, резервы здесь не меняются.</span>
            <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
              Обновить
            </Button>
          </div>
        )}
        {offline && !venueChanged && (
          <HallOfflineBanner store={live.updatedAt} timeZone={day.timezone}>
            {day.businessDate !== (date ?? today)
              ? `Этот день без связи не сохранён — на экране ${formatDayMonth(day.businessDate) ?? day.businessDate}.`
              : null}
          </HallOfflineBanner>
        )}
        {live.stale && !venueChanged && !offline && (
          // Вне приглушённой области: повтор должен нажиматься и пока экран «грузится».
          <div
            role="status"
            className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm"
          >
            <span>
              {day.businessDate !== (date ?? today)
                ? `Не удалось открыть этот день. На экране — ${formatDayMonth(day.businessDate) ?? day.businessDate}.`
                : <>Не удалось обновить зал. Показано на <HallUpdatedAtTime store={live.updatedAt} timeZone={day.timezone} />.</>}
            </span>
            <Button variant="outline" size="sm" onClick={() => void live.refresh()}>
              Повторить
            </Button>
          </div>
        )}
        {unclosed && (
          <div
            role="status"
            className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm"
          >
            <span>
              С прошлых дней не закрыто: <b className="font-semibold tabular-nums">{unclosed.count}</b>
            </span>
            {/* Переход — на самый ранний день с незакрытым. */}
            <Button variant="outline" size="sm" onClick={() => setDate(unclosed.firstDate)}>
              Показать: {dayLabel(unclosed.firstDate, today)}
            </Button>
          </div>
        )}
        <div
          aria-busy={live.loading || undefined}
          // Пока грузится другой день, прежний приглушён.
          className={cn("mt-4 transition-opacity duration-150", live.loading && "pointer-events-none opacity-60")}
        >
          {noTables ? (
            <EmptyState
              className="mt-2"
              icon={LayoutGrid}
              title="В заведении пока нет столов"
              description="Залы и столы заводятся в карточке заведения, во вкладке «Столы»"
              action={
                canEditTables ? (
                  <Button size="sm" asChild>
                    <Link href={`/org/venues/${venueId}?tab=tables`}>Открыть столы заведения</Link>
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <Tabs value={view} onValueChange={(v) => setView(v as HallView)} className={tabStyle.tabs}>
              <TabsRow
                // На узком экране переключатели переносятся под вкладки.
                className="flex-wrap"
                tabs={
                  <TabsList aria-label="Вид зала" className="w-auto flex-auto">
                    <TabsTrigger value="cards">Столы</TabsTrigger>
                    <TabsTrigger value="list">Список{listCount === null ? "" : ` (${listCount})`}</TabsTrigger>
                    <TabsTrigger value="timeline">Таймлайн</TabsTrigger>
                  </TabsList>
                }
                aside={
                  <div className="ml-auto flex flex-wrap items-end justify-end gap-2">
                    {view === "list" && <DoneToggle count={hiddenDone} pressed={showDone} onChange={setShowDone} />}
                    <OverviewToggle
                      open={overviewOpen}
                      onOpenChange={setOverviewOpen}
                      controls="hall-overview"
                      ariaLabel="Обзор: показатели зала и загрузка по часам"
                    />
                  </div>
                }
              />
              <ExpandPanel id="hall-overview" open={overviewOpen} replayOnOpen className="mb-5">
                <HallOverview />
              </ExpandPanel>
              {HALL_VIEWS.map((v) => (
                <TabsContent key={v} value={v} className="!mt-0">
                  <HallViewSlot view={v}>
                    {v === "cards" && <TablesView />}
                    {v === "list" && <ReservationsView />}
                    {v === "timeline" && <TimelineView />}
                  </HallViewSlot>
                </TabsContent>
              ))}
            </Tabs>
          )}
        </div>
      </PageFrame>
      {shownBooking && <BookingDrawer key={bookingSeq} open={booking !== null} prefill={shownBooking} onClose={closeBooking} />}
      {shownReservation && (
        <ReservationDrawer
          key={selectSeq}
          open={selectedReservationId !== null}
          reservationId={shownReservation}
          intent={selectIntent}
          onClose={closeReservation}
        />
      )}
      {shownCash && <CashSeatingPanel key={cashSeq} open={cashTable !== null} tableId={shownCash} intent={cashIntent} onClose={closeCash} />}
      <DeleteReservationDialog target={deleting} onClose={() => setDeleting(null)} />
    </HallContext.Provider>
  );
}

const VIEW_LABEL: Record<HallView, string> = { cards: "Столы", list: "Список", timeline: "Таймлайн" };

/** Место вида в оболочке; содержимое — «Столы», «Резервы», «Таймлайн». */
function HallViewSlot({ view, children }: { view: HallView; children?: ReactNode }) {
  return (
    <section aria-label={VIEW_LABEL[view]} data-testid={`hall-view-${view}`}>
      {children}
    </section>
  );
}

/** Плашка «Нет интернета — данные на …»: время берёт сама, зал из-за него не перерисовывается. */
function HallOfflineBanner({ store, timeZone, children }: { store: ValueStore<number>; timeZone: string; children?: ReactNode }) {
  const at = useHallUpdatedAt(store);
  return (
    <OfflineBanner className="mt-4" at={at} timeZone={timeZone}>
      {children}
    </OfflineBanner>
  );
}

function HallUpdatedAtTime({ store, timeZone }: { store: ValueStore<number>; timeZone: string }) {
  const at = useHallUpdatedAt(store);
  return <>{new Date(at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone })}</>;
}
