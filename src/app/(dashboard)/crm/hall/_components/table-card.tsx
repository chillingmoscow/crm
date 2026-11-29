"use client";

import type { MouseEvent, ReactNode } from "react";
import { Armchair, CalendarPlus, Cake, Check, Clock, Gem, MessageSquare, RotateCcw, ScanFace, Timer, UserRound } from "lucide-react";
import { PersonAvatar } from "@/components/people/person-avatar";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import type { TableCardModel } from "@/lib/hall/card";
import type { HallDayReservation, HallGuest } from "@/lib/hall/map";
import { formatClock } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { countRu } from "@/lib/format/plural";
import type { HallCardVariant } from "@/lib/hall/view-prefs";
import { cn } from "@/lib/utils";
import type { TableFit } from "./hall-context";

export const NO_GUEST = "Гость без резерва";

export const guestCount = (n: number) => countRu(n, "гость", "гостя", "гостей");
export const firstName = (g: HallGuest | null) => g?.name.split(" ")[0] || "гость";

/**
 * Карточка стола (вид «Столы», прототип `hostess-floor.html`). Все карточки одной
 * высоты, что бы на них ни было: шапка (номер, название, статус в одну строку),
 * тело (гость или ближайший резерв) и нижняя строка — у всех одинаковые.
 *
 * - Сидят: кольцо времени вокруг аватара, имя целиком, «3 гостя · 22:30–01:30»
 *   (засиделись — «+0:05» красным); крупного таймера нет — кольцо и статус
 *   говорят то же.
 * - Ждём / опаздывают / скоро: гость и «резерв на 23:37 · 2 гостя».
 * - Пожелания — третьей строкой тела; следующий резерв стола — в нижней строке,
 *   поэтому они не вытесняют друг друга.
 * - Свободен: в теле — ближайший резерв (если есть), внизу при наведении —
 *   «Разместить» и «Резерв».
 *
 * `fit` — итог «Подобрать стол»: подходит — синяя рамка и «Подходит на …»,
 * не подходит — карточка гаснет; `undefined` — подбор закрыт.
 * Кнопки действий видны только на широком экране: телефон — только просмотр.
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
  onOpenGuest,
  variant = "classic",
  onReopen,
  reopening = false,
}: {
  table: HallTable;
  model: TableCardModel<HallDayReservation>;
  fit: TableFit | undefined;
  /** «22:00–01:00» — промежуток подбора для подписи «Подходит на …». */
  fitRange: string;
  /** Есть право менять резервы: кнопки рисуются (на телефоне их скрывает CSS). */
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
  /** Открыть мини-карточку резерва. */
  onOpen: (r: HallDayReservation) => void;
  /** Открыть полную карточку гостя (клик по имени); нет — имя открывает резерв. */
  onOpenGuest?: (r: HallDayReservation) => void;
  /** Вид карточки — временный выбор варианта (`HALL_CARD_VARIANTS`). */
  variant?: HallCardVariant;
  /** Закрытый на сегодня стол — снова в работу. */
  onReopen?: () => void;
  reopening?: boolean;
}) {
  const { kind, main, following } = model;
  const free = kind === "free";
  const canSeat = canAct && free && isToday;
  const clickable = interactive && free;
  const activate = canSeat ? onSeat : onBook;
  const open = !free && kind !== "closed" && main ? () => onOpen(main) : null;
  // Имя гостя (синеет при наведении) — сразу карточка гостя; остальная карточка — резерв.
  const openName = open && main?.guest && onOpenGuest ? () => onOpenGuest(main) : open;
  const fitOk = fit?.ok === true;
  const dim = fit !== undefined && !fitOk;
  const fitLine = fitOk ? (
    <FooterLine icon={<Check />} className="font-medium text-brand">
      Подходит на {fitRange}
    </FooterLine>
  ) : null;

  // Нижняя строка: что показано всегда (`info`), постоянная кнопка (`action`) и
  // кнопки, которые появляются при наведении (`hoverActions`).
  const info: ReactNode = free ? fitLine : fitLine ?? (following ? <NextLine r={following} free={false} /> : null);
  let action: ReactNode = null;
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
  if (kind === "closed" && canAct && isToday && onReopen) {
    action = (
      <Button size="sm" variant="outline" className="h-8 shrink-0" status={reopening ? "pending" : undefined} onClick={stop(onReopen)}>
        <RotateCcw />
        Вернуть в работу
      </Button>
    );
  }
  if (kind === "waiting" && main && canAct) {
    action = (
      <Button size="sm" className="h-8 shrink-0" status={arriving ? "pending" : undefined} onClick={stop(() => onArrive(main))}>
        <Check />
        Пришли
      </Button>
    );
  }
  if (fitOk && canAct && !free) {
    hoverActions = (
      <Button size="sm" variant="outline" className="h-8 flex-1" onClick={stop(onBook)}>
        <CalendarPlus />
        Резерв на {fitRange.split("–")[0]}
      </Button>
    );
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
        "group relative flex h-full flex-col rounded-lg border bg-card shadow-sm",
        "transition-[transform,box-shadow,border-color,opacity] duration-300 ease-[var(--ease-soft)]",
        "outline-none",
        // Действия — только с мышью на широком экране; на телефоне карточка не нажимается.
        clickable && !dim && "md:cursor-pointer md:hover:-translate-y-0.5 md:hover:shadow-md md:active:translate-y-0",
        clickable && dim && "md:cursor-pointer",
        open && "cursor-pointer md:hover:-translate-y-0.5 md:hover:shadow-md md:active:translate-y-0",
        model.alert === "warning" && "border-amber-500/50",
        model.alert === "danger" && "border-destructive/40",
        kind === "closed" && "border-dashed bg-transparent shadow-none",
        // «Акцент»: занятый стол подкрашен цветом статуса, слева — полоса.
        variant === "accent" && !free && kind !== "closed" && ACCENT[model.tone],
        (fitOk || selected) && "border-brand ring-2 ring-brand/15",
        dim && "opacity-40 shadow-none",
        flash && "ring-4 ring-brand/30",
      )}
    >
      {/* Шапка всегда в одну строку: название стола уступает место статусу. */}
      <div className={cn("flex items-end gap-2 px-4", variant === "accent" ? "h-12" : "h-11")}>
        <span className={cn("min-w-5 shrink-0 font-bold leading-none tracking-tight", variant === "accent" ? "text-2xl" : "text-xl")}>{table.code}</span>
        <span className="min-w-0 flex-1 truncate text-sm leading-none text-muted-foreground">{table.name}</span>
        <StatusBadge tone={model.tone} className="shrink-0 whitespace-nowrap">
          {model.label}
        </StatusBadge>
      </div>

      <div className={cn("min-w-0 px-4", variant === "compact" ? "h-[58px] pt-2.5" : "h-[92px] pt-3.5")}>
        {variant === "compact"
          ? <CompactBody model={model} onOpen={openName} following={free ? following : null} />
          : <CardBody model={model} onOpen={openName} following={free ? following : null} bar={variant === "bar"} reason={table.closedReason} />}
      </div>

      <CardFooter info={info} action={action} hoverActions={hoverActions} quiet={free} />
    </div>
  );
}

function stop(fn: () => void) {
  return (e: MouseEvent) => {
    e.stopPropagation();
    fn();
  };
}

function CardBody({ model, onOpen, following, bar = false, reason }: {
  model: TableCardModel<HallDayReservation>;
  onOpen: (() => void) | null;
  /** Свободный стол: ближайший резерв — тихой строкой. */
  following: HallDayReservation | null;
  /** Вариант «Шкала»: время сидящих — полосой с началом и концом, вместо кольца. */
  bar?: boolean;
  /** Почему стол сегодня не используется. */
  reason?: string | null;
}) {
  const { kind, main, timer } = model;
  if (kind === "closed") {
    return (
      <div className="text-[13px] text-muted-foreground">
        <p>Сегодня стол закрыт</p>
        {reason ? <p className="mt-1 line-clamp-2 text-foreground">{reason}</p> : null}
      </div>
    );
  }
  if (kind === "free") {
    return following ? <p className="text-[13px] text-muted-foreground"><NextLine r={following} free /></p> : null;
  }
  if (!main) return null;
  const guest = main.guest;

  let avatar: ReactNode;
  let meta: ReactNode;
  if (kind === "seated" && timer && bar) {
    const tone = timer.over ? "bg-destructive" : timer.ending ? "bg-amber-500" : "bg-foreground/70";
    return (
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center">
            <GuestAvatar guest={guest} />
          </span>
          <div className="min-w-0 flex-1">
            <GuestName guest={guest} onOpen={onOpen} />
            <p className="truncate text-[13px] text-muted-foreground">
              {guestCount(main.partySize)}
              {main.wishes && <> · <MessageSquare className="inline size-3.5 align-[-2px]" aria-label="Пожелания" /> <span data-tip={main.wishes}>{main.wishes}</span></>}
            </p>
          </div>
        </div>
        <div className="mt-2.5 flex items-center gap-2 text-xs tabular-nums text-muted-foreground">
          <span>{formatClock(main.arrivedMin ?? main.startMin)}</span>
          <span className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
            <span className={cn("absolute inset-y-0 left-0 rounded-full transition-[width] duration-700", tone)} style={{ width: `${timer.progress * 100}%` }} />
          </span>
          <span className={cn(timer.ending && "text-amber-700 dark:text-amber-400", timer.over && "font-semibold text-destructive")}>
            {timer.overBy ?? timer.until}
          </span>
        </div>
      </div>
    );
  }
  if (kind === "seated" && timer) {
    const ring = timer.over ? "danger" : timer.ending ? "warning" : "normal";
    avatar = (
      <TimeRing progress={timer.progress} tone={ring}>
        <GuestAvatar guest={guest} />
      </TimeRing>
    );
    meta = (
      <>
        {guestCount(main.partySize)} ·{" "}
        <span className={cn("tabular-nums", timer.ending && "text-amber-700 dark:text-amber-400", timer.over && "text-destructive")}>
          {formatClock(main.arrivedMin ?? main.startMin)}–{timer.until}
          {timer.overBy && <b className="font-semibold"> {timer.overBy}</b>}
        </span>
      </>
    );
  } else {
    avatar = (
      <span className="flex size-11 shrink-0 items-center justify-center">
        <GuestAvatar guest={guest} />
      </span>
    );
    meta = <>{model.waitText} · {guestCount(main.partySize)}</>;
  }

  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-3">
        {avatar}
        <div className="min-w-0 flex-1">
          <GuestName guest={guest} onOpen={onOpen} />
          <p className="truncate text-[13px] text-muted-foreground">{meta}</p>
        </div>
      </div>
      {main.wishes && (
        <p className="mt-1.5 flex min-w-0 items-center gap-1.5 pl-14 text-[13px] text-muted-foreground" data-tip={main.wishes}>
          <MessageSquare className="size-3.5 shrink-0" aria-label="Пожелания" />
          <span className="truncate">{main.wishes}</span>
        </p>
      )}
    </div>
  );
}

/** «Акцент»: мягкий фон и полоса слева цветом статуса. */
const ACCENT: Record<TableCardModel["tone"], string> = {
  success: "",
  neutral: "border-l-[3px] border-l-foreground/60",
  info: "border-l-[3px] border-l-brand bg-brand/[0.04]",
  warning: "border-l-[3px] border-l-amber-500 bg-amber-500/[0.05]",
  danger: "border-l-[3px] border-l-destructive bg-destructive/[0.04]",
};

/**
 * Вариант «Компакт»: без аватара — имя и одна строка «3 гостя · 22:30–01:30»,
 * пожелания — значком с подсказкой. Карточка ниже на треть.
 */
function CompactBody({ model, onOpen, following }: {
  model: TableCardModel<HallDayReservation>;
  onOpen: (() => void) | null;
  following: HallDayReservation | null;
}) {
  const { kind, main, timer } = model;
  if (kind === "closed") return <p className="text-[13px] text-muted-foreground">Сегодня стол закрыт</p>;
  if (kind === "free") return following ? <p className="text-[13px] text-muted-foreground"><NextLine r={following} free /></p> : null;
  if (!main) return null;
  const meta = kind === "seated" && timer ? (
    <>
      {guestCount(main.partySize)} ·{" "}
      <span className={cn("tabular-nums", timer.ending && "text-amber-700 dark:text-amber-400", timer.over && "text-destructive")}>
        {formatClock(main.arrivedMin ?? main.startMin)}–{timer.until}
        {timer.overBy && <b className="font-semibold"> {timer.overBy}</b>}
      </span>
    </>
  ) : <>{model.waitText} · {guestCount(main.partySize)}</>;
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-1.5">
        <GuestName guest={main.guest} onOpen={onOpen} />
        {main.wishes && (
          <span className="shrink-0 text-muted-foreground" data-tip={main.wishes} role="img" aria-label={`Пожелания: ${main.wishes}`}>
            <MessageSquare className="size-3.5" />
          </span>
        )}
      </div>
      <p className="truncate text-[13px] text-muted-foreground">{meta}</p>
    </div>
  );
}

/**
 * Нижняя строка — одной высоты у всех карточек: постоянная кнопка «Пришли» и
 * сведения (следующий резерв, итог подбора), кнопки при наведении поверх.
 * `quiet` — свободный стол: без черты, пока строка пустая.
 */
function CardFooter({ info, action, hoverActions, quiet }: {
  info: ReactNode;
  action: ReactNode;
  hoverActions: ReactNode;
  quiet: boolean;
}) {
  const empty = !info && !action;
  return (
    <div
      className={cn(
        "relative mt-auto flex h-12 shrink-0 items-center gap-3 overflow-hidden border-t px-4 text-[13px] text-muted-foreground",
        quiet && empty ? "border-transparent md:group-hover:border-border/60 md:group-focus-within:border-border/60" : "border-border/60",
        action && "md:pl-3",
      )}
    >
      {action && <div className="hidden md:flex">{action}</div>}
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

/** Следующий резерв стола: у занятого — «Дальше 20:00 · …», у свободного — «Резерв в 20:00 · …». */
function NextLine({ r, free }: { r: HallDayReservation; free: boolean }) {
  return (
    <FooterLine icon={<Clock />}>
      {free ? "Резерв в" : "Дальше"} <b className="font-semibold tabular-nums text-foreground">{formatClock(r.startMin)}</b> ·{" "}
      {firstName(r.guest)}, {guestCount(r.partySize)}
    </FooterLine>
  );
}

/**
 * Аватар гостя: фото (с правом на базу гостей) или инициалы. С фото наведение и
 * фокус открывают крупное фото (`PersonAvatar`) — новый сотрудник узнает гостя в лицо.
 */
export function GuestAvatar({ guest }: { guest: HallGuest | null }) {
  if (!guest) {
    return (
      <span className="flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground" role="img" aria-label={NO_GUEST}>
        <UserRound className="size-4" />
      </span>
    );
  }
  return <PersonAvatar name={guest.name} src={guest.photoUrl} />;
}

/** Имя и значки: постоянный, день рождения, Face ID, часто опаздывает. Имя открывает карточку гостя (или резерв, если базы гостей не видно). */
function GuestName({ guest, onOpen }: { guest: HallGuest | null; onOpen?: (() => void) | null }) {
  const label = guest?.name ?? NO_GUEST;
  return (
    <div className="flex min-w-0 items-center gap-1">
      {onOpen ? (
        <button
          type="button"
          data-tip={label}
          onClick={stop(onOpen)}
          className="min-w-0 truncate rounded-sm text-left text-sm font-semibold outline-none transition-colors hover:text-brand focus-visible:ring-2 focus-visible:ring-ring"
        >
          {label}
        </button>
      ) : (
        <span className="truncate text-sm font-semibold" data-tip={label}>{label}</span>
      )}
      {guest && <GuestMarks guest={guest} late />}
    </div>
  );
}

export function GuestMarks({ guest, late = false }: { guest: HallGuest; /** Показать и «часто опаздывает». */ late?: boolean }) {
  const marks: { key: string; label: string; icon: ReactNode; className: string }[] = [];
  if (late && guest.flags.oftenLate) {
    const avg = Math.round(guest.stats.avgLate ?? 0);
    marks.push({
      key: "late", label: avg > 0 ? `Обычно опаздывает на ${avg} мин` : "Часто опаздывает",
      icon: <Timer />, className: "text-amber-700 dark:text-amber-400",
    });
  }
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

/** Кольцо времени резерва вокруг аватара: обычное → жёлтое за 15 мин до конца → красное после. */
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
