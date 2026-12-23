"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ChevronRight, Clock, Crown, Gamepad2, ReceiptText, Search, Users, X } from "lucide-react";
import { PartySizeInput } from "@/components/crm/party-size-input";
import { MAX_PARTY_SINGLE } from "@/lib/hall/event";
import { cashWalkInsAt, checksText } from "@/lib/hall/cash-seating";
import { checksCount } from "@/lib/hall/open-orders";
import { SegmentSwitch } from "@/components/shared/segment-switch";
import { toast } from "sonner";
import { PersonAvatar } from "@/components/people/person-avatar";
import { formatRub } from "@/components/shared/money";
import { ExpandPanel } from "@/components/shared/overview-toggle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { errorText } from "@/lib/actions/error-text";
import { unwrapAction } from "@/lib/actions/result";
import { tableFit } from "@/lib/hall/capacity";
import { friendChipText, friendLine, friendsInHall, seatsText, type FriendInHall } from "@/lib/hall/friends";
import { walkInMinutes } from "@/lib/hall/card";
import { randomUuid } from "@/lib/hall/uuid";
import { guestVisitsText, type GuestHit } from "@/lib/hall/map";
import { sharedAt, sharedSeatText } from "@/lib/hall/shared-seat";
import { tableState } from "@/lib/hall/status";
import { formatClock, formatDuration } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { formatPhoneDisplay } from "@/lib/format/phone";
import { cn } from "@/lib/utils";
import { CashTableInfo } from "./cash-table-info";
import { reservationCommand, searchGuests, reservationCompanions } from "./hall-actions";
import { useSameParty } from "./use-same-party";
import { useRequestKeys } from "./use-reservation-actions";
import { repeatedSeat } from "@/lib/hall/repeated-seat";
import { joinTarget } from "@/lib/hall/live-reservation";
import { peekRestoredDraft, takeRestoredDraft, useDeployDraft } from "@/lib/deploy/client";
import { RESTORED_TEXT } from "@/lib/deploy/failure";

/** Имя черновика окна посадки (безопасная выкатка, src/lib/deploy/client.ts). */
export const SEAT_DRAFT_FORM = "hall.seat";
/** Черновик окна «Разместить»: стол, гости, причина «Не используется сегодня» и ключ запроса. */
export type SeatDraft = {
  tableId: string;
  party: number;
  guest: GuestHit | null;
  closeOpen: boolean;
  reason: string;
  request: string;
};
import { useHall } from "./hall-context";
import { firstName, GuestBriefLine, GuestHitBadges, GuestHitStatus, GuestMarks, guestCount, partyName } from "./table-card";

/** Короче этого «у гостей» — предупреждаем: посадка короче обычных 3 часов. */
const SHORT_VISIT_MIN = 180;

/** Ответ команды брони: ревизия для «Отменить»; у посадки — опоздание, записанное базой. */
export type SeatedResult = { id: string; revision: number; lateMin?: number };


/**
 * «Разместить за столом N» — окно у карточки свободного стола (спека, «Экран
 * „Зал“»): сколько гостей, необязательный гость из базы, предупреждение о
 * следующего резерва, «Резерв» / «Разместить» (посадка без резерва). Стол, где уже
 * сидят или ждут по резерву, тоже можно занять (499) — окно спрашивает. У стола «Занят
 * по кассе» сверху — заказ и те, кого оттуда закрыли (`CashTableInfo`). Описания
 * стола здесь нет: гости уже пришли, продавать им зону незачем. Ошибка базы —
 * здесь же, над кнопками.
 */
export function SeatPopover({
  table,
  defaultParty,
  onBook,
  onClose,
  onSeated,
  onCloseToday,
}: {
  table: HallTable;
  defaultParty: number;
  onBook: () => void;
  onClose: () => void;
  onSeated: (result: SeatedResult, party: number, guest: GuestHit | null) => void;
  /** «Не используется сегодня»: закрыть стол на рабочий день с причиной (окно закроется). */
  onCloseToday: (reason: string) => Promise<void>;
}) {
  const hall = useHall();
  // Окно открылось после обновления приложения — с введённым до него.
  const [restored] = useState(() => {
    const d = peekRestoredDraft<SeatDraft>(SEAT_DRAFT_FORM);
    return d && d.tableId === table.id ? d : null;
  });
  useEffect(() => {
    if (restored) takeRestoredDraft(SEAT_DRAFT_FORM);
  }, [restored]);
  // «Не используется сегодня»: переключатель раскрывает причину — без неё стол не закрыть.
  const [closeOpen, setCloseOpen] = useState(restored?.closeOpen ?? false);
  const [reason, setReason] = useState(restored?.reason ?? "");
  const [closing, setClosing] = useState(false);
  const [party, setParty] = useState(restored?.party ?? defaultParty);
  const [guest, setGuest] = useState<GuestHit | null>(restored?.guest ?? null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // «Подсадить к знакомому» — своя команда; блокировка с «Разместить» общая.
  const [joining, setJoining] = useState<string | null>(null);
  // «Вернуть за стол» — тоже своя команда.
  const [returning, setReturning] = useState<string | null>(null);
  // Один ключ запроса на окно: повтор того же действия не посадит гостей дважды
  // (и после перезагрузки на новую версию — ключ в черновике).
  const [request] = useState(() => restored?.request ?? randomUuid());
  useDeployDraft(SEAT_DRAFT_FORM, true, { tableId: table.id, party, guest, closeOpen, reason, request } satisfies SeatDraft);

  // Следующая бронь стола — от «сейчас», а не от момента открытия окна.
  const state = tableState(table, hall.occupancy, hall.nowMin);
  const next = state.next;
  const gap = next ? next.startMin - hall.nowMin : null;
  const occupied = state.current !== null;
  const closed = state.status === "closed";
  // Касса уже записала здесь гостей — «Это они же?»; о них дальше не говорим.
  const cashHere = closed ? [] : cashWalkInsAt(hall.occupancy, [table.id]);
  const cashChecks = hall.day.openOrders.filter((o) => cashHere.some((r) => r.id === o.reservationId));
  const [same, setSame] = useState<"same" | "other" | "">("");
  const { merge: mergeCash } = useSameParty();
  // За столом уже сидят или он держит резерв (499): посадить можно — окно спрашивает.
  const shared = closed ? null : sharedSeatText([sharedAt(table, hall.occupancy.filter((x) => !cashHere.includes(x)), hall.nowMin, partyName)]);
  const nextGuest = hall.occupancy.find((r) => r.id === next?.id)?.guest ?? null;
  // Открыт заказ на кассе, а за столом никто не сидит. Сидят — заказ их, о нём не говорим.
  const order = occupied || closed ? null : hall.cashier.get(table.id) ?? null;
  const title = order ? `Стол ${table.code} занят по кассе` : `Разместить за столом ${table.code}`;

  // Свойства стола — чипами со значками, а не строкой через точки.
  const facts: { key: string; icon: ReactNode; text: string; tip?: string }[] = [
    {
      key: "guests",
      icon: <Users />,
      text: table.comfortGuests >= table.maxGuests ? guestCount(table.maxGuests) : `${table.comfortGuests}–${table.maxGuests} гостей`,
      tip: table.comfortGuests >= table.maxGuests ? undefined : `Комфортно ${table.comfortGuests}, максимум ${table.maxGuests}`,
    },
    ...(table.console ? [{ key: "console", icon: <Gamepad2 />, text: table.console.toUpperCase() }] : []),
    ...(table.isVip
      ? [{ key: "vip", icon: <Crown />, text: table.vipHourPrice ? `VIP · ${formatRub(table.vipHourPrice)}/ч` : "VIP" }]
      : []),
  ];

  // Сажать можно любую компанию: за большой стол — одного, если других мест нет;
  // тесно — с подсказкой стола («подставить стул»).
  const fit = tableFit(table, party);
  const hint = {
    over: { text: "больше вместимости", warn: true },
    crowded: { text: "будет тесно", warn: true },
    roomy: { text: "большой стол", warn: false },
    sized: null,
  }[fit];

  const closeToday = async () => {
    if (pending || closing || !reason.trim()) return;
    setClosing(true);
    setError(null);
    try {
      await onCloseToday(reason.trim());
    } catch (e) {
      setError(errorText(e, "Не удалось закрыть стол на сегодня"));
      setClosing(false);
    }
  };

  const submit = async () => {
    if (pending || joining || returning || closed) return;
    if (cashHere.length > 0 && !same) {
      setError("Ответьте, это те же гости или другая компания");
      return;
    }
    const join = same === "same" ? cashHere : [];
    setPending(true);
    setError(null);
    try {
      const result = await hall.apply(await reservationCommand("walk_in", {
        request,
        input: { partySize: party, tableIds: [table.id], guest: guest ? { id: guest.id } : null },
      }));
      // «Это они»: забрать посадку кассы; «Отменить» — по ревизии после этого.
      let done: SeatedResult = result;
      if (join.length) {
        const revision = await mergeCash(result.id, join);
        if (revision !== null) done = { ...result, revision };
      }
      // Гостей уже посадили этим окном (ответ потерялся), а потом поправили окно — второй
      // посадки нет. Подсветка и «Отменить» — по записанному в базе, не по окну.
      if (result.repeated) {
        toast.info("Гости уже были размещены до обновления приложения — проверьте число гостей");
        const stored = repeatedSeat(result, party, guest);
        onSeated(done, stored.party, stored.guest);
      } else onSeated(done, party, guest);
    } catch (e) {
      setError(errorText(e, "Не удалось разместить гостей. Проверьте соединение и повторите"));
      setPending(false);
    }
  };

  return (
    <div className="flex flex-col" aria-label={title} role="group">
      <div className="flex items-start gap-3 px-4 pb-3 pt-4">
        <div className="min-w-0">
          <h3 className="text-base font-semibold tracking-tight">{title}</h3>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span className="mr-0.5 truncate text-[13px] text-muted-foreground">{table.name}</span>
            {facts.map((f) => (
              <span
                key={f.key}
                data-tip={f.tip}
                className="inline-flex h-6 items-center gap-1 rounded-md bg-muted px-2 text-xs tabular-nums text-foreground/80 [&_svg]:size-3.5 [&_svg]:text-muted-foreground"
              >
                {f.icon}
                {f.text}
              </span>
            ))}
          </div>
        </div>
        <Button variant="ghost" size="icon" className="-mr-2 -mt-1 ml-auto size-8 [@media(pointer:coarse)]:size-10 shrink-0" aria-label="Закрыть" onClick={onClose}>
          <X />
        </Button>
      </div>

      <div className="flex flex-col gap-4 px-4 pb-4">
        {order && (
          <CashTableInfo
            table={table}
            order={order}
            disabled={pending || closing || joining !== null}
            returning={returning}
            onReturning={setReturning}
            onReturned={onClose}
          />
        )}
        <div>
          <div className="mb-2 text-[13px] font-medium">Сколько гостей</div>
          <div className="flex items-center gap-1">
            <PartySizeInput value={party} max={MAX_PARTY_SINGLE} onChange={setParty} />
            {hint && (
              <span className={cn("ml-auto text-right text-xs text-muted-foreground", hint.warn && "text-amber-700 dark:text-amber-400")}>
                {hint.text}
              </span>
            )}
          </div>
          {fit === "crowded" && table.seatingNote ? (
            <p className="mt-2 text-[13px] text-amber-700 dark:text-amber-400">{table.seatingNote}</p>
          ) : null}
        </div>

        <div>
          <div className="mb-2 flex justify-between text-[13px] font-medium">
            Гость <span className="font-normal text-muted-foreground">необязательно</span>
          </div>
          {guest ? <PickedGuest guest={guest} onClear={() => setGuest(null)} /> : <GuestSearch onPick={setGuest} />}
          {/* Без key: один экземпляр на окно — место под чипами раскрывается и сворачивается плавно. */}
          <FriendsToJoin guest={guest} party={party} onJoined={onClose} busy={pending || closing || returning !== null} joining={joining} setJoining={setJoining} />
        </div>

        {closed ? (
          <Note warn icon={<AlertTriangle />}>
            Стол закрыт на сегодня — разместить здесь нельзя.
          </Note>
        ) : shared ? (
          <Note warn icon={<AlertTriangle />}>
            {shared} Всё равно посадить?
          </Note>
        ) : next ? (
          <Note warn={gap !== null && gap < SHORT_VISIT_MIN} icon={<Clock />}>
            В {formatClock(next.startMin)} здесь резерв: {firstName(nextGuest)}, {guestCount(next.partySize)}. У гостей{" "}
            {formatDuration(walkInMinutes(gap))}.
          </Note>
        ) : null /* Резервов дальше нет — подсказка не нужна, разместим на 3 часа. */}
        {cashHere.length > 0 && (
          <div className="flex flex-col gap-2">
            <Note warn icon={<ReceiptText />}>
              Касса уже записала здесь гостей с {formatClock(Math.min(...cashHere.map((r) => r.arrivedMin ?? r.startMin)))}
              {cashChecks.length ? `, ${checksText(checksCount(cashChecks), cashChecks.reduce((sum, o) => sum + o.total, 0))}` : ""}. Это они же?
            </Note>
            <SegmentSwitch
              ariaLabel="Это они же?"
              className="flex w-full"
              buttonClassName="flex-1 text-sm"
              disabled={pending}
              value={same}
              onChange={setSame}
              options={[{ value: "same", label: "Это они" }, { value: "other", label: "Другая компания" }]}
            />
          </div>
        )}

        {!closed && (
          <div className="flex flex-col gap-2">
            <label className="flex items-center justify-between gap-3 text-[13px]">
              <span>
                Не используется сегодня
                <span className="block text-xs text-muted-foreground">Стол пропадёт из рассадки до конца дня</span>
              </span>
              <Switch checked={closeOpen} disabled={pending || closing || occupied} onCheckedChange={setCloseOpen} />
            </label>
            {closeOpen && (
              <>
                <Input
                  value={reason}
                  maxLength={200}
                  autoFocus
                  placeholder="Почему стол не используется"
                  aria-label="Почему стол не используется"
                  onChange={(e) => setReason(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void closeToday();
                    }
                  }}
                />
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!reason.trim() || pending}
                  status={closing ? "pending" : undefined}
                  onClick={() => void closeToday()}
                >
                  Не использовать сегодня
                </Button>
              </>
            )}
          </div>
        )}

        {restored && !error && (
          <p role="status" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[13px]">
            {RESTORED_TEXT}
          </p>
        )}
        {error && (
          <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-[13px] text-destructive">
            {error}
          </p>
        )}
      </div>

      {/* Прилипает к низу: окно с предупреждениями на невысоком экране прокручивается. */}
      <div className="sticky bottom-0 flex gap-2 border-t bg-popover px-4 py-3">
        <Button variant="outline" size="sm" className="flex-1" onClick={onBook}>
          Резерв
        </Button>
        <Button size="sm" className="flex-1" disabled={closed || joining !== null || returning !== null} status={pending ? "pending" : undefined} onClick={() => void submit()}>
          {shared ? "Всё равно разместить" : "Разместить"}
        </Button>
      </div>
    </div>
  );
}

/** Сколько чипов знакомых видно сразу; остальные — под «+N». */
const FRIEND_CHIPS = 2;

/**
 * «Знакомые в зале» выбранного гостя — компактными чипами под гостем: аватар, «Анна ·
 * VIP-1 · 2 места», стрелка. Нажатие на чип подсаживает: добавляет гостей к резерву
 * знакомого (число гостей + N) и записывает выбранного гостя по имени — стол знакомого занят, отдельной посадки за ним быть не
 * может. Мест не хватает — чип серый, без стрелки, с подсказкой. Больше двух — «+N»
 * раскрывает остальные. Место под чипами появляется плавно (ExpandPanel): окно не
 * прыгает. Только с правом на подробности (сервер иначе знакомых не отдаёт).
 */
function FriendsToJoin({ guest, party, onJoined, busy, joining: pending, setJoining: setPending }: {
  guest: GuestHit | null;
  party: number;
  onJoined: () => void;
  /** «Разместить» или закрытие стола в полёте — подсаживать нельзя. */
  busy: boolean;
  joining: string | null;
  setJoining: (id: string | null) => void;
}) {
  const hall = useHall();
  const { requestFor } = useRequestKeys();
  // Ответ на «Подсадить» потерялся — повторное нажатие доводит до прежней цели (`joinTarget`),
  // а не прибавляет гостей ещё раз к уже обновившемуся резерву.
  const targets = useRef(new Map<string, { from: number; to: number }>());
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  // Другой гость — свёрнутый список и без прежней ошибки.
  const guestId = guest?.id ?? null;
  useEffect(() => {
    setAll(false);
    setError(null);
  }, [guestId]);
  const friends = guest && hall.day.canSeeDetails ? friendsInHall(guest.friendIds, "", hall.occupancy, hall.day.tables) : [];
  const shown = all ? friends : friends.slice(0, FRIEND_CHIPS);
  const rest = friends.length - shown.length;
  const join = async (f: FriendInHall) => {
    const r = hall.occupancy.find((x) => x.id === f.reservationId);
    if (!r || pending || busy || f.free < party) return;
    setPending(f.reservationId);
    setError(null);
    const attempt = `${r.id}:${guest!.id}:${party}`;
    const target = joinTarget(targets.current.get(attempt), r.partySize, party);
    if (!target) {
      targets.current.delete(attempt);
      setError(`Состав за столом изменился: сейчас ${guestCount(r.partySize)}. Проверьте и подсадите ещё раз, если нужно`);
      setPending(null);
      return;
    }
    targets.current.set(attempt, target);
    try {
      const result = await reservationCommand("update", { id: r.id, revision: r.revision, request: requestFor(`join:${r.id}:${r.revision}:${party}`), input: { partySize: target.to } });
      // Ответ пришёл — исход известен; помнить число нужно, только пока он неизвестен.
      targets.current.delete(attempt);
      const saved = await hall.apply(result);
      // Выбранный гость записывается в эту посадку по имени — визит попадёт в его историю.
      try {
        const names = [...r.companions, { id: guest!.id }].map((c) => ({ id: c.id }));
        await hall.apply(await reservationCompanions(r.id, saved.revision, requestFor(`join-names:${r.id}:${saved.revision}:${guest!.id}`), names));
        toast.success(`Подсадили ${guestCount(party)} к ${f.name} · ${f.tables.length > 1 ? "столы" : "стол"} ${f.tables.join(", ")}`);
      } catch (e) {
        toast.error(`Гостей подсадили, а имя не записалось. ${errorText(e, "Добавьте гостя через «Изменить»")}`);
      }
      onJoined();
    } catch (e) {
      setError(errorText(e, "Не удалось подсадить гостей"));
    } finally {
      setPending(null);
    }
  };
  return (
    <ExpandPanel open={friends.length > 0}>
      <div className="pt-2.5">
        <p className="mb-1.5 text-xs text-muted-foreground">Знакомые в зале</p>
        <div className="flex flex-wrap gap-1.5">
          {shown.map((f) => {
            const room = f.free >= party;
            const tip = room
              ? `Подсадить ${guestCount(party)} к резерву: ${f.name}`
              : f.free > 0
                ? `За столом ${f.tables.join(", ")} свободно ${seatsText(f.free)} — гостей больше`
                : `За столом ${f.tables.join(", ")} мест нет`;
            return (
              <button
                key={f.reservationId}
                type="button"
                // Без нативного disabled: серый чип остаётся в Tab и показывает подсказку (DS «Чип с аватаром»).
                aria-disabled={!room || pending !== null || busy}
                aria-label={`${friendLine(f)}. ${tip}`}
                data-tip={tip}
                onClick={() => void join(f)}
                className={cn(
                  "inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border pl-0.5 pr-2 text-[13px] transition-colors duration-200",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  room ? "hover:border-foreground/25 hover:bg-muted/60" : "cursor-default text-muted-foreground opacity-70",
                  pending === f.reservationId && "opacity-60",
                )}
              >
                <PersonAvatar name={f.name} src={f.photoUrl} size="sm" interactive={false} />
                <span className="truncate">{friendChipText(f)}</span>
                {room && <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
              </button>
            );
          })}
          {rest > 0 && (
            <button
              type="button"
              onClick={() => setAll(true)}
              aria-label={`Показать ещё ${rest}`}
              className="inline-flex h-7 items-center rounded-full border px-2.5 text-[13px] text-muted-foreground transition-colors duration-200 hover:border-foreground/25 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              +{rest}
            </button>
          )}
        </div>
        {error && <p role="alert" className="mt-1.5 text-[13px] text-destructive">{error}</p>}
      </div>
    </ExpandPanel>
  );
}

function Note({ warn = false, icon, children }: { warn?: boolean; icon: ReactNode; children: ReactNode }) {
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-lg p-3 text-[13px] [&_svg]:mt-px [&_svg]:size-4 [&_svg]:shrink-0",
        warn ? "border border-amber-500/30 bg-amber-500/10" : "bg-muted text-muted-foreground",
      )}
    >
      {icon}
      <div>{children}</div>
    </div>
  );
}

/**
 * Поиск гостя по телефону или имени (`searchGuests`, от 2 символов). Enter —
 * первый найденный по тому, что сейчас в поле (пока ответ на новый ввод не
 * пришёл, Enter ничего не выбирает). У часто опаздывающих — метка «Часто опаздывает».
 */
export function GuestSearch({ onPick, placeholder = "Телефон или имя" }: { onPick: (g: GuestHit) => void; placeholder?: string }) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<GuestHit[] | null>(null);
  // Для какого запроса пришли `hits`: Enter не берёт находку прежнего ввода.
  const [hitsFor, setHitsFor] = useState("");
  const [failed, setFailed] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    const q = query.trim();
    const id = ++seq.current;
    if (q.length < 2) {
      setHits(null);
      setFailed(false);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const found = unwrapAction(await searchGuests(q));
        if (id !== seq.current) return;
        setHits(found.slice(0, 5));
        setHitsFor(q);
        setFailed(false);
      } catch {
        if (id !== seq.current) return;
        setHits(null);
        setFailed(true);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && hits?.[0] && hitsFor === query.trim()) {
              e.preventDefault();
              onPick(hits[0]);
            }
          }}
          placeholder={placeholder}
          aria-label="Найти гостя"
          autoComplete="off"
          className="pl-9"
        />
      </div>
      {failed && <p className="mt-2 text-xs text-destructive">Не удалось найти гостей. Повторите</p>}
      {hits && (
        <div className="motion-rise mt-2 overflow-hidden rounded-lg border">
          {hits.length === 0 ? (
            <p className="px-3 py-2 text-[13px] text-muted-foreground">Никого не нашли — разместим без гостя</p>
          ) : (
            hits.map((g, i) => (
              <button
                key={g.id}
                type="button"
                onClick={() => onPick(g)}
                className={cn(
                  "flex w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
                  i > 0 && "border-t border-border/60",
                )}
              >
                <PersonAvatar name={g.name} size="md" interactive={false} />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-1">
                    <span className="line-clamp-2 break-words text-sm font-medium">{g.name}</span>
                    <GuestMarks guest={g} />
                  </span>
                  <span className="block break-words text-xs text-muted-foreground">
                    {[g.phone && formatPhoneDisplay(g.phone), g.group, guestVisitsText(g.stats)].filter(Boolean).join(" · ")}
                  </span>
                  <GuestBriefLine guest={g} />
                </span>
                <GuestHitBadges guest={g} lateTip="Часто опаздывает" />
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function PickedGuest({ guest, onClear }: { guest: GuestHit; onClear: () => void }) {
  const { visits, late, avgLate } = guest.stats;
  return (
    <div className="motion-rise flex items-center gap-3 rounded-lg border px-3 py-2">
      <PersonAvatar name={guest.name} interactive={false} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1">
          <span className="line-clamp-2 break-words text-sm font-semibold">{guest.name}</span>
          <GuestMarks guest={guest} />
          <GuestHitStatus guest={guest} />
        </div>
        <div className="break-words text-xs text-muted-foreground">
          {[guest.phone && formatPhoneDisplay(guest.phone), guestVisitsText(guest.stats), guest.group && guest.discount != null ? `${guest.group}, ${guest.discount} %` : guest.group]
            .filter(Boolean)
            .join(" · ")}
        </div>
        <GuestBriefLine guest={guest} />
        {guest.flags.oftenLate && visits > 0 && (
          <div className="text-xs text-amber-700 dark:text-amber-400">
            Опаздывает в {Math.round((late / visits) * 100)} % визитов
            {avgLate > 0 ? `, в среднем на ${Math.round(avgLate)} мин` : ""}
          </div>
        )}
      </div>
      <Button variant="ghost" size="icon" className="size-8 [@media(pointer:coarse)]:size-10 shrink-0" aria-label="Выбрать другого гостя" onClick={onClear}>
        <X />
      </Button>
    </div>
  );
}
