"use client";

import type { MouseEvent, ReactNode } from "react";
import { Armchair, CalendarPlus, Cake, Check, Clock, Gem, MessageSquare, Phone, ScanFace, UserRound } from "lucide-react";
import { PersonAvatar } from "@/components/people/person-avatar";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import type { TableCardModel } from "@/lib/hall/card";
import type { HallDayReservation, HallGuest } from "@/lib/hall/map";
import { formatClock } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { countRu } from "@/lib/format/plural";
import { cn } from "@/lib/utils";
import type { TableFit } from "./hall-context";

export const NO_GUEST = "Гость без брони";

export const guestCount = (n: number) => countRu(n, "гость", "гостя", "гостей");
export const firstName = (g: HallGuest | null) => g?.name.split(" ")[0] || "гость";

/**
 * Карточка стола (вид «Столы», прототип `hostess-floor.html`): номер, название
 * и статус словом; ниже — главное, на одной высоте во всех карточках; внизу —
 * следующая бронь. Вместимость и приставка на карточке не показываются.
 *
 * Свободный стол — минимальная карточка: шапка и одна тихая строка, только
 * если есть что сказать (ближайшая бронь, итог подбора). «Разместить» и
 * «Резерв» появляются на её месте при наведении или фокусе.
 *
 * `fit` — итог «Подобрать стол»: подходит — синяя рамка и «Подходит на …»,
 * не подходит — карточка гаснет; `undefined` — подбор закрыт.
 * Кнопки действий видны только на широком экране: телефон — только просмотр.
 * Стол с гостями (сидят, ждём, скоро придут) по нажатию открывает
 * мини-карточку брони (`onOpen`) — и на телефоне, там она только для
 * просмотра; с клавиатуры — кнопка-имя гостя.
 */
export function TableCard({
  table,
  model,
  fit,
  fitRange,
  canAct,
  interactive,
  isToday,
  flash,
  selected,
  arriving,
  onSeat,
  onBook,
  onArrive,
  onOpen,
}: {
  table: HallTable;
  model: TableCardModel<HallDayReservation>;
  fit: TableFit | undefined;
  /** «22:00–01:00» — промежуток подбора для подписи «Подходит на …». */
  fitRange: string;
  /** Есть право менять брони: кнопки рисуются (на телефоне их скрывает CSS). */
  canAct: boolean;
  /** Карточка и окно посадки откликаются на нажатие: широкий экран, после гидратации. */
  interactive: boolean;
  isToday: boolean;
  /** Подсветить карточку после действия. */
  flash: boolean;
  /** Открыто окно «Разместить» у этой карточки. */
  selected: boolean;
  arriving: boolean;
  /** Открыть «Разместить за столом N». */
  onSeat: () => void;
  onBook: () => void;
  onArrive: (r: HallDayReservation) => void;
  /** Открыть мини-карточку брони в теле карточки. */
  onOpen: (r: HallDayReservation) => void;
}) {
  const { kind, main, following } = model;
  const free = kind === "free";
  const canSeat = canAct && free && isToday;
  const clickable = interactive && free;
  const activate = canSeat ? onSeat : onBook;
  const open = !free && kind !== "closed" && main ? () => onOpen(main) : null;
  const fitOk = fit?.ok === true;
  const dim = fit !== undefined && !fitOk;

  let info: ReactNode = following ? <NextLine r={following} free={free} /> : null;
  let actions: ReactNode = null;
  let hoverActions: ReactNode = null;

  if (free && canAct) {
    hoverActions = (
      <>
        {isToday && (
          <Button size="sm" className="h-8 flex-1" onClick={stop(onSeat)}>
            <Armchair />
            Разместить
          </Button>
        )}
        <Button size="sm" variant="outline" className="h-8 flex-1" onClick={stop(onBook)}>
          <CalendarPlus />
          Резерв
        </Button>
      </>
    );
  }
  if (kind === "waiting" && main && canAct) {
    const phone = main.guest?.phone;
    actions = (
      <>
        <Button size="sm" className="h-8 flex-1" status={arriving ? "pending" : undefined} onClick={stop(() => onArrive(main))}>
          <Check />
          Пришли
        </Button>
        {phone && (
          <Button size="sm" variant="outline" className="h-8 flex-1" asChild>
            <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} onClick={(e) => e.stopPropagation()}>
              <Phone />
              Позвонить
            </a>
          </Button>
        )}
      </>
    );
  }
  if (kind === "soon" && main?.wishes) {
    info = <FooterLine icon={<MessageSquare />}>{main.wishes}</FooterLine>;
  }
  if (fitOk) {
    info = (
      <FooterLine icon={<Check />} className="font-medium text-brand">
        Подходит на {fitRange}
      </FooterLine>
    );
    if (canAct && !free) {
      hoverActions = (
        <Button size="sm" variant="outline" className="h-8 flex-1" onClick={stop(onBook)}>
          <CalendarPlus />
          Резерв на {fitRange.split("–")[0]}
        </Button>
      );
    }
  }

  return (
    <div
      role="group"
      aria-label={`Стол ${table.code}`}
      // Фокус возвращается сюда, когда закрывается окно посадки, а кнопки «Разместить» уже нет.
      tabIndex={-1}
      // Клик по всей карточке — удобство для мыши; с клавиатуры — кнопки «Разместить» /
      // «Резерв» (появляются при фокусе), без кнопки внутри кнопки.
      onClick={clickable ? activate : open ?? undefined}
      className={cn(
        // Строки карточки — строки сетки «Столов» (subgrid, см. tables-view): шапка, гости, низ.
        "group relative row-span-3 grid grid-rows-subgrid rounded-lg border bg-card shadow-sm",
        "transition-[transform,box-shadow,border-color,opacity] duration-300 ease-[var(--ease-soft)]",
        "outline-none",
        // Действия — только с мышью на широком экране; на телефоне карточка не нажимается.
        clickable && !dim && "md:cursor-pointer md:hover:-translate-y-0.5 md:hover:shadow-md md:active:translate-y-0",
        clickable && dim && "md:cursor-pointer",
        open && "cursor-pointer md:hover:-translate-y-0.5 md:hover:shadow-md md:active:translate-y-0",
        model.alert === "warning" && "border-amber-500/50",
        model.alert === "danger" && "border-destructive/40",
        kind === "closed" && "border-dashed bg-transparent shadow-none",
        (fitOk || selected) && "border-brand ring-2 ring-brand/15",
        dim && "opacity-40 shadow-none",
        flash && "ring-4 ring-brand/30",
      )}
    >
      {/* Длинный статус («Опаздывают 136 мин · не пришли?») не режет название стола:
          не помещается в строку — переносится под номер, прижатый вправо. Шапки ряда
          растут вместе (subgrid), содержимое шапки прижато кверху. */}
      <div className="flex flex-wrap content-start items-center gap-x-2 gap-y-1.5 px-4 pt-4">
        <span className="min-w-5 text-xl font-bold leading-none tracking-tight">{table.code}</span>
        <span className="min-w-0 truncate text-sm text-muted-foreground">{table.name}</span>
        <StatusBadge tone={model.tone} className="ml-auto shrink-0">
          {model.label}
        </StatusBadge>
      </div>

      {free ? (
        // Свободный: строка-подсказка и кнопки при наведении на одном месте, без нижней полосы.
        <FreeSlot info={info} hoverActions={hoverActions} />
      ) : (
        <>
          <div className="flex flex-col p-4">
            <CardBody model={model} onOpen={open} />
          </div>
          <CardFooter info={info} actions={actions} hoverActions={hoverActions} />
        </>
      )}
    </div>
  );
}

function stop(fn: () => void) {
  return (e: MouseEvent) => {
    e.stopPropagation();
    fn();
  };
}

function CardBody({ model, onOpen }: { model: TableCardModel<HallDayReservation>; onOpen: (() => void) | null }) {
  const { kind, main, timer } = model;
  if (kind === "closed") return <p className="text-[13px] text-muted-foreground">Сегодня стол закрыт</p>;
  if (!main) return null;
  const guest = main.guest;

  if (kind === "seated" && timer) {
    const ring = timer.over ? "danger" : timer.ending ? "warning" : "normal";
    return (
      <div className="flex min-w-0 items-center gap-3">
        <TimeRing progress={timer.progress} tone={ring}>
          <GuestAvatar guest={guest} />
        </TimeRing>
        <div className="min-w-0 flex-1">
          <GuestName guest={guest} onOpen={onOpen} />
          <p className="truncate text-[13px] text-muted-foreground">
            {guestCount(main.partySize)} · с {formatClock(main.arrivedMin ?? main.startMin)}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <div
            className={cn("text-xl font-semibold leading-tight tracking-tight tabular-nums", timer.over && "text-destructive")}
            aria-label={`Сидят ${timer.elapsed}`}
          >
            {timer.elapsed}
          </div>
          <div
            className={cn(
              "text-xs tabular-nums text-muted-foreground",
              timer.ending && "text-amber-700 dark:text-amber-400",
              timer.over && "text-destructive",
            )}
          >
            {timer.rest}
          </div>
        </div>
      </div>
    );
  }

  // Ждём / опаздывают / скоро придут.
  const late = guest?.flags.oftenLate;
  const avgLate = Math.round(guest?.stats.avgLate ?? 0);
  // Строка гостя — та же, что у сидящих (аватар и две строки): имя на одной высоте во всех
  // карточках; «обычно опаздывает» — отдельной строкой ниже.
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex size-11 shrink-0 items-center justify-center">
          <GuestAvatar guest={guest} />
        </span>
        <div className="min-w-0 flex-1">
          <GuestName guest={guest} onOpen={onOpen} />
          <p className="truncate text-[13px] text-muted-foreground">
            {model.waitText} · {guestCount(main.partySize)}
          </p>
        </div>
      </div>
      {late && (
        <p className="mt-1 truncate pl-14 text-[13px] text-amber-700 dark:text-amber-400">
          {avgLate > 0 ? `обычно опаздывает на ${avgLate} мин` : "часто опаздывает"}
        </p>
      )}
    </div>
  );
}

/**
 * Тело свободного стола: тихая строка (ближайшая бронь, «Подходит на …») или
 * ничего; при наведении и фокусе на её месте — «Разместить» и «Резерв».
 * Место под кнопки держится, только когда они есть (на телефоне их нет).
 */
function FreeSlot({ info, hoverActions }: { info: ReactNode; hoverActions: ReactNode }) {
  if (!info && !hoverActions) return <div aria-hidden className="pb-4" />;
  return (
    <div className={cn("relative flex items-center px-4 pb-4 pt-2.5 text-[13px] text-muted-foreground", !info && "max-md:hidden")}>
      <div
        className={cn(
          "flex h-8 min-w-0 items-center transition-[opacity,transform] duration-300 ease-[var(--ease-soft)]",
          hoverActions && "md:group-focus-within:-translate-y-1 md:group-focus-within:opacity-0 md:group-hover:-translate-y-1 md:group-hover:opacity-0",
        )}
      >
        {info}
      </div>
      {hoverActions && (
        <div
          className={cn(
            "pointer-events-none absolute inset-x-3 bottom-4 hidden translate-y-1 items-center gap-2 opacity-0 md:flex",
            "transition-[opacity,transform] duration-300 ease-[var(--ease-soft)]",
            "group-focus-within:pointer-events-auto group-focus-within:translate-y-0 group-focus-within:opacity-100",
            "group-hover:pointer-events-auto group-hover:translate-y-0 group-hover:opacity-100",
          )}
        >
          {hoverActions}
        </div>
      )}
    </div>
  );
}

/** Нижняя строка занятого стола: сведения, постоянные кнопки (ждём гостей) или кнопка при наведении (подбор). */
function CardFooter({ info, actions, hoverActions }: {
  info: ReactNode;
  actions: ReactNode;
  hoverActions: ReactNode;
}) {
  if (!info && !actions && !hoverActions) return null;
  const base = "relative flex h-12 items-center gap-2 overflow-hidden border-t border-border/60 px-4 text-[13px] text-muted-foreground";
  if (actions) {
    return (
      // На телефоне вместо кнопок — следующая бронь (или ничего).
      <div className={cn(base, !info && "max-md:hidden", "md:px-3")}>
        <div className="hidden w-full items-center gap-2 md:flex">{actions}</div>
        <div className="flex min-w-0 md:hidden">{info}</div>
      </div>
    );
  }
  return (
    <div className={cn(base, !info && "max-md:hidden")}>
      <div
        className={cn(
          "flex min-w-0 transition-[opacity,transform] duration-300 ease-[var(--ease-soft)]",
          hoverActions && "md:group-focus-within:-translate-y-2 md:group-focus-within:opacity-0 md:group-hover:-translate-y-2 md:group-hover:opacity-0",
        )}
      >
        {info}
      </div>
      {hoverActions && (
        <div
          className={cn(
            "pointer-events-none absolute inset-0 hidden translate-y-2 items-center gap-2 px-3 opacity-0 md:flex",
            "transition-[opacity,transform] duration-300 ease-[var(--ease-soft)]",
            "group-focus-within:pointer-events-auto group-focus-within:translate-y-0 group-focus-within:opacity-100",
            "group-hover:pointer-events-auto group-hover:translate-y-0 group-hover:opacity-100",
          )}
        >
          {hoverActions}
        </div>
      )}
    </div>
  );
}

function FooterLine({ icon, children, className }: { icon: ReactNode; children: ReactNode; className?: string }) {
  return (
    <span className={cn("flex min-w-0 items-center gap-2 [&_svg]:size-4 [&_svg]:shrink-0", className)}>
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}

/** Следующая бронь стола: у занятого — «Дальше 20:00 · …», у свободного — «Резерв в 20:00 · …». */
function NextLine({ r, free }: { r: HallDayReservation; free: boolean }) {
  return (
    <FooterLine icon={<Clock />}>
      {free ? "Резерв в" : "Дальше"} <b className="font-semibold tabular-nums text-foreground">{formatClock(r.startMin)}</b> ·{" "}
      {firstName(r.guest)}, {guestCount(r.partySize)}
    </FooterLine>
  );
}

export function GuestAvatar({ guest }: { guest: HallGuest | null }) {
  if (!guest) {
    return (
      <span className="flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground" role="img" aria-label={NO_GUEST}>
        <UserRound className="size-4" />
      </span>
    );
  }
  return <PersonAvatar name={guest.name} interactive={false} />;
}

/** Имя и значки: постоянный, день рождения, Face ID. Имя открывает мини-карточку брони. */
function GuestName({ guest, onOpen }: { guest: HallGuest | null; onOpen?: (() => void) | null }) {
  const label = guest?.name ?? NO_GUEST;
  return (
    <div className="flex min-w-0 items-center gap-1">
      {onOpen ? (
        <button
          type="button"
          onClick={stop(onOpen)}
          className="min-w-0 truncate rounded-sm text-left text-sm font-semibold outline-none transition-colors hover:text-brand focus-visible:ring-2 focus-visible:ring-ring"
        >
          {label}
        </button>
      ) : (
        <span className="truncate text-sm font-semibold">{label}</span>
      )}
      {guest && <GuestMarks guest={guest} />}
    </div>
  );
}

export function GuestMarks({ guest }: { guest: HallGuest }) {
  const marks: { key: string; label: string; icon: ReactNode; className: string }[] = [];
  if (guest.flags.birthdayToday) marks.push({ key: "bday", label: "День рождения сегодня", icon: <Cake />, className: "text-brand" });
  if (guest.flags.regular) marks.push({ key: "regular", label: "Постоянный гость", icon: <Gem />, className: "text-violet-700 dark:text-violet-400" });
  if (guest.flags.faceId) marks.push({ key: "face", label: "Проходит по Face ID", icon: <ScanFace />, className: "text-emerald-700 dark:text-emerald-400" });
  if (!marks.length) return null;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {marks.map((m) => (
        <span key={m.key} role="img" aria-label={m.label} data-tip={m.label} className={cn("inline-flex [&_svg]:size-4", m.className)}>
          {m.icon}
        </span>
      ))}
    </span>
  );
}

/** Кольцо времени брони вокруг аватара: обычное → жёлтое за 15 мин до конца → красное после. */
function TimeRing({ progress, tone, children }: { progress: number; tone: "normal" | "warning" | "danger"; children: ReactNode }) {
  return (
    <span className="relative flex size-11 shrink-0 items-center justify-center">
      <svg viewBox="0 0 44 44" className="absolute inset-0 size-11 -rotate-90" aria-hidden>
        <circle cx="22" cy="22" r="20" fill="none" strokeWidth="2.5" className="stroke-muted" />
        <circle
          cx="22"
          cy="22"
          r="20"
          fill="none"
          strokeWidth="2.5"
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray="100"
          strokeDashoffset={100 * (1 - progress)}
          className={cn(
            "transition-[stroke-dashoffset,stroke] duration-700 ease-[var(--ease-soft)]",
            tone === "normal" && "stroke-foreground",
            tone === "warning" && "stroke-amber-500",
            tone === "danger" && "stroke-destructive",
          )}
        />
      </svg>
      {children}
    </span>
  );
}
