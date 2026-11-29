"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Armchair, CalendarPlus, Check, Clock, Minus, Plus, Search, X } from "lucide-react";
import { PersonAvatar } from "@/components/people/person-avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import { errorText } from "@/lib/actions/error-text";
import { unwrapAction } from "@/lib/actions/result";
import { capacityText, tableFit } from "@/lib/hall/capacity";
import { WALK_IN_MIN_GAP, walkInMinutes } from "@/lib/hall/card";
import { randomUuid } from "@/lib/hall/uuid";
import type { GuestHit } from "@/lib/hall/map";
import { tableState } from "@/lib/hall/status";
import { formatClock, formatDuration } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { formatPhoneDisplay } from "@/lib/format/phone";
import { countRu } from "@/lib/format/plural";
import { cn } from "@/lib/utils";
import { reservationCommand, searchGuests } from "./hall-actions";
import { useHall } from "./hall-context";
import { ToggleChip } from "./toggle-chip";
import { firstName, GuestMarks, guestCount } from "./table-card";

/** Частые причины — в один клик; любую другую пишут в поле. */
const CLOSE_REASONS = ["Технические работы", "Протечка", "Мероприятие"];

/** Короче этого «у гостей» — предупреждаем: посадка короче обычных 3 часов. */
const SHORT_VISIT_MIN = 180;

/** Ответ команды брони: ревизия для «Отменить»; у посадки — опоздание, записанное базой. */
export type SeatedResult = { id: string; revision: number; lateMin?: number };

/**
 * «Разместить за столом N» — окно у карточки свободного стола (спека, «Экран
 * „Зал“»): сколько гостей, необязательный гость из базы, предупреждение о
 * следующей брони, «Забронировать» / «Разместить» (посадка без брони). Ошибка базы («Стол ещё
 * занят…») — здесь же, над кнопками.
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
  // «Не используется сегодня»: переключатель раскрывает причину — без неё стол не закрыть.
  const [closeOpen, setCloseOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [closing, setClosing] = useState(false);
  const [party, setParty] = useState(defaultParty);
  const [guest, setGuest] = useState<GuestHit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // Один ключ запроса на окно: повтор того же действия не посадит гостей дважды.
  const [request] = useState(() => randomUuid());

  // Следующая бронь стола — от «сейчас», а не от момента открытия окна.
  const state = tableState(table, hall.occupancy, hall.nowMin);
  const next = state.next;
  const gap = next ? next.startMin - hall.nowMin : null;
  // Пока окно открыто, стол могли занять с другого устройства — база всё равно откажет.
  const occupied = state.current !== null;
  const closed = state.status === "closed";
  const blocked = occupied || closed || (gap !== null && gap < WALK_IN_MIN_GAP);
  const nextGuest = hall.occupancy.find((r) => r.id === next?.id)?.guest ?? null;

  const sub = [
    table.name,
    `гостей ${capacityText(table)}`,
    table.console?.toUpperCase(),
    table.isVip && table.vipHourPrice ? `${table.vipHourPrice.toLocaleString("ru-RU")} ₽/ч` : null,
  ].filter(Boolean).join(" · ");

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
    if (pending || blocked) return;
    setPending(true);
    setError(null);
    try {
      const result = await hall.apply(await reservationCommand("walk_in", {
        request,
        input: { partySize: party, tableIds: [table.id], guest: guest ? { id: guest.id } : null },
      }));
      onSeated(result, party, guest);
    } catch (e) {
      setError(errorText(e, "Не удалось разместить гостей. Проверьте соединение и повторите"));
      setPending(false);
    }
  };

  return (
    <div className="flex flex-col" aria-label={`Разместить за столом ${table.code}`} role="group">
      <div className="flex items-start gap-3 px-4 pb-3 pt-4">
        <div className="min-w-0">
          <h3 className="text-base font-semibold tracking-tight">Разместить за столом {table.code}</h3>
          <p className="mt-0.5 truncate text-[13px] text-muted-foreground">{sub}</p>
          {table.description ? <TableDescription text={table.description} /> : null}
        </div>
        <Button variant="ghost" size="icon" className="-mr-2 -mt-1 ml-auto size-8 shrink-0" aria-label="Закрыть" onClick={onClose}>
          <X />
        </Button>
      </div>

      <div className="flex flex-col gap-4 px-4 pb-4">
        <div>
          <div className="mb-2 text-[13px] font-medium">Сколько гостей</div>
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="icon"
              aria-label="Меньше гостей"
              disabled={party <= 1}
              onClick={() => setParty((p) => Math.max(1, p - 1))}
            >
              <Minus />
            </Button>
            <span className="w-14 text-center text-xl font-semibold tabular-nums" aria-live="polite">{party}</span>
            <Button
              variant="outline"
              size="icon"
              aria-label="Больше гостей"
              disabled={party >= 60}
              onClick={() => setParty((p) => Math.min(60, p + 1))}
            >
              <Plus />
            </Button>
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
        </div>

        {occupied || closed ? (
          <Note warn icon={<AlertTriangle />}>
            {closed
              ? "Стол закрыт на сегодня — разместить здесь нельзя."
              : "За столом уже сидят гости — сначала закройте стол или выберите другой."}
          </Note>
        ) : next ? (
          gap !== null && gap <= 0 ? (
            // Время брони уже наступило (гости опаздывают): стол ждёт их.
            <Note warn icon={<AlertTriangle />}>
              Здесь ждут бронь на {formatClock(next.startMin)}: {firstName(nextGuest)}, {guestCount(next.partySize)} — сначала
              отметьте приход или неявку.
            </Note>
          ) : gap !== null && gap < WALK_IN_MIN_GAP ? (
            <Note warn icon={<AlertTriangle />}>
              В {formatClock(next.startMin)} здесь бронь: {firstName(nextGuest)}, {guestCount(next.partySize)}. До неё меньше{" "}
              {WALK_IN_MIN_GAP} минут — без брони здесь не разместить.
            </Note>
          ) : (
            <Note warn={gap !== null && gap < SHORT_VISIT_MIN} icon={<Clock />}>
              В {formatClock(next.startMin)} здесь бронь: {firstName(nextGuest)}, {guestCount(next.partySize)}. У гостей{" "}
              {formatDuration(walkInMinutes(gap))}.
            </Note>
          )
        ) : (
          <Note icon={<Check />}>Броней на стол больше нет: разместим на 3 ч.</Note>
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
                <div className="flex flex-wrap gap-1.5">
                  {CLOSE_REASONS.map((r) => (
                    <ToggleChip key={r} pressed={reason === r} onClick={() => setReason(r)}>
                      {r}
                    </ToggleChip>
                  ))}
                </div>
                <Input
                  value={reason}
                  maxLength={200}
                  autoFocus
                  placeholder="Причина"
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

        {error && (
          <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-[13px] text-destructive">
            {error}
          </p>
        )}
      </div>

      <div className="flex gap-2 border-t px-4 py-3">
        <Button variant="outline" size="sm" className="flex-1" onClick={onBook}>
          <CalendarPlus />
          Забронировать
        </Button>
        <Button size="sm" className="flex-1" disabled={blocked} status={pending ? "pending" : undefined} onClick={() => void submit()}>
          <Armchair />
          Разместить
        </Button>
      </div>
    </div>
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

/** Описание зоны: две строки, по нажатию — целиком (у VIP-комнат оно длинное). */
function TableDescription({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => setOpen((v) => !v)}
      className={cn(
        "mt-1.5 block w-full whitespace-pre-line text-left text-[13px] text-muted-foreground hover:text-foreground",
        !open && "line-clamp-2",
      )}
    >
      {text}
    </button>
  );
}

const visitsText = (g: GuestHit) => (g.stats.visits ? countRu(g.stats.visits, "визит", "визита", "визитов") : "новый гость");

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
                    <span className="truncate text-sm font-medium">{g.name}</span>
                    <GuestMarks guest={g} />
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[g.phone && formatPhoneDisplay(g.phone), visitsText(g)].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {g.flags.oftenLate && (
                  <StatusBadge tone="warning" icon={<Clock />} tip="Часто опаздывает" className="shrink-0">
                    Опаздывает
                  </StatusBadge>
                )}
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
          <span className="truncate text-sm font-semibold">{guest.name}</span>
          <GuestMarks guest={guest} />
        </div>
        <div className="truncate text-xs text-muted-foreground">
          {[guest.phone && formatPhoneDisplay(guest.phone), visitsText(guest), guest.group && guest.discount != null ? `${guest.group}, ${guest.discount} %` : guest.group]
            .filter(Boolean)
            .join(" · ")}
        </div>
        {guest.flags.oftenLate && visits > 0 && (
          <div className="text-xs text-amber-700 dark:text-amber-400">
            Опаздывает в {Math.round((late / visits) * 100)} % визитов
            {avgLate > 0 ? `, в среднем на ${Math.round(avgLate)} мин` : ""}
          </div>
        )}
      </div>
      <Button variant="ghost" size="icon" className="size-8 shrink-0" aria-label="Выбрать другого гостя" onClick={onClear}>
        <X />
      </Button>
    </div>
  );
}
