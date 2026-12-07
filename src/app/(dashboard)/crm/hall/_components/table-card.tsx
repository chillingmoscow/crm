"use client";

import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from "react";
import { Cake, Check, Clock, Flame, Gem, Hourglass, MessageSquare, SquareParking, PartyPopper, ReceiptText, ScanFace, Timer, UserRound } from "lucide-react";
import { PersonAvatar } from "@/components/people/person-avatar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { StatusBadge } from "@/components/ui/status-badge";
import { seatedTimer, soonFree, type TableCardModel } from "@/lib/hall/card";
import { isEvent } from "@/lib/hall/event";
import { cashTotalText, isCashRow } from "@/lib/hall/cash-seating";
import { cashierCaption } from "@/lib/hall/open-orders";
import { firstName, guestBriefLines, hallGuestStatus, type HallDayReservation, type HallGuest } from "@/lib/hall/map";
import { hookahMixText } from "@/lib/hall/hookah";
import { GuestStatusBadge } from "@/components/crm/guest-status-badge";
import { passText } from "@/lib/hall/pass";
import { formatClock } from "@/lib/hall/time";
import type { HallTable } from "@/lib/hall/types";
import { countRu } from "@/lib/format/plural";
import type { HallCardVariant } from "@/lib/hall/view-prefs";
import { cn } from "@/lib/utils";
import { useHall, type TableFit } from "./hall-context";
import { useGuestPrefetch } from "./use-guest-prefetch";

export const NO_GUEST = "Гость без резерва";

/** Имя компании в вопросе «уже сидят …»; без гостя — null (скажется «гости»). */
export const partyName = (r: { guest: { name: string } | null }) => (r.guest ? firstName(r.guest) : null);

/** Напоминание о пропуске на парковку в нижней строке карточки (`showPassReminder`). */
export type CardPass = {
  r: HallDayReservation;
  /** Пропуск — следующим гостям, а не тем, кто в теле карточки: «Пропуск к 22:00». */
  forTime: string | null;
  plates: string[];
  ordered: boolean;
  busy: boolean;
  onToggle: (ordered: boolean) => void;
};

/**
 * «Кальян к приходу» в нижней строке карточки (`hookahCardFor`): пока кальян не передан —
 * и до прихода гостей, и пока они сидят. Галочка — та же отметка, что «Передал(а)» на станции.
 */
export type CardHookah = {
  r: HallDayReservation;
  /** Кальян — следующим гостям стола: «Кальян к 22:00». */
  forTime: string | null;
  handed: boolean;
  busy: boolean;
  /** Поставить или снять «передан мастеру» (как отметка пропуска). */
  onToggle: (handed: boolean) => void;
};

export const guestCount = (n: number) => countRu(n, "гость", "гостя", "гостей");
export { firstName };

/**
 * Перетаскивание карточки в виде «Столы» (`TablesView`, правила — `src/lib/hall/drag.ts`).
 * `source` — эту карточку тащат; `target` — куда можно бросить то, что тащат:
 * «ok» — синяя рамка, «soon» — можно, но скоро чужой резерв (янтарная рамка, бросок
 * спросит подтверждение), «refused» — карточка гаснет; `hover` — плашка, которую карточка
 * показывает, пока над ней указатель («Пересадить за стол 5», «Занят 21:00–23:00»): наведение
 * перерисовывает только эту карточку, а не весь зал; `overlay` — отказ базы после броска.
 */
export type CardDrag = {
  draggable: boolean;
  source: boolean;
  target: "ok" | "soon" | "refused" | null;
  hover: { tone: "ok" | "soon" | "refused"; text: string } | null;
  overlay: { tone: "error"; text: string } | null;
  onDragStart: (e: DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
  onDragOver: (e: DragEvent<HTMLDivElement>) => void;
  onDrop: (e: DragEvent<HTMLDivElement>) => void;
};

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
 * - Свободен: шапка, внизу — ближайший резерв (если есть). Кнопок на карточке
 *   нет: нажатие открывает «Разместить за столом N» (другой день — новый резерв),
 *   правая кнопка — меню «Разместить» / «Резерв». С клавиатуры свободная
 *   карточка сама кнопка: Tab, Enter или пробел.
 * - За 10 минут до резерва с машинами нижняя строка вместо «Дальше …» напоминает
 *   «☐ Заказать пропуск · А123ВС77» (`pass`).
 * - Открыт заказ на кассе Quick Resto (`model.cashier`): нижняя строка — «Занят по кассе ·
 *   3 690 ₽ · 1 гость · с 17:42» (у сидящих — тоже, вместо «Дальше …»; резерв стола в
 *   ближайшие 2 часа дописывается: «· резерв 19:30»). Стол без гостей
 *   резерва с заказом — статус «Занят по кассе», нажимается как свободный (посадка — с
 *   предупреждением, его задаёт вид «Столы»). Пока пропуск не заказан, карточка
 *   подсвечена: янтарный ореол с пульсацией, в «Классике» — ещё рамка и фон. Рамка
 *   опоздания и «время вышло» главнее — тогда пропуск остаётся только строкой.
 *
 * `fit` — итог «Подобрать стол»: подходит — синяя рамка и «Подходит на …»,
 * не подходит — карточка гаснет; `undefined` — подбор закрыт.
 * Кнопки действий видны только на широком экране: телефон — только просмотр.
 * `drag` — перетаскивание (`CardDrag`); без него карточка не тащится и не принимает брошенное.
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
  onRowMenu,
  variant = "classic",
  drag,
  onReopen,
  reopening = false,
  pass = null,
  hookah = null,
  timezone,
  nowMin,
  match = null,
  onDecline,
  onClose,
  onKeep,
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
  flash: "brand" | "success" | null;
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
  /** Правая кнопка по строке компании, когда их за столом несколько, — действия этой компании. */
  onRowMenu?: (e: MouseEvent, r: HallDayReservation) => void;
  /** Вид карточки: «Классика» или «Акцент» (`HALL_CARD_VARIANTS`). */
  variant?: HallCardVariant;
  drag?: CardDrag;
  /** Закрытый на сегодня стол — снова в работу. */
  onReopen?: () => void;
  reopening?: boolean;
  /** Пора заказать пропуск гостям этого стола; null — не нужно. */
  pass?: CardPass | null;
  /** Кальян к приходу не передан; null — не нужно. */
  hookah?: CardHookah | null;
  /** Пояс заведения — время открытия заказа на кассе. */
  timezone: string;
  /** «Сейчас» экрана, минуты дня: строка кассы называет резерв стола в ближайшие 2 часа. */
  nowMin: number;
  /** «Это он?»: на столе ждущего резерва открылся заказ. */
  match?: { openedMin: number | null } | null;
  onDecline?: (r: HallDayReservation) => void;
  /** «Стол рассчитан. Закрыть?» — «Закрыть стол» и «Ещё сидят». */
  onClose?: (r: HallDayReservation) => void;
  onKeep?: (r: HallDayReservation) => void;
}) {
  const { kind, main, following } = model;
  // «Занят по кассе» по резервам свободен: нажимается и сажает так же (с предупреждением).
  const free = kind === "free" || kind === "cashier";
  const canSeat = canAct && free && isToday;
  const clickable = interactive && free;
  const activate = canSeat ? onSeat : onBook;
  const open = !free && kind !== "closed" && main ? () => onOpen(main) : null;
  // Имя гостя (синеет при наведении) — сразу карточка гостя; остальная карточка — резерв.
  const openName = open && main?.guest && onOpenGuest ? () => onOpenGuest(main) : open;
  const fitOk = fit?.ok === true;
  // Пока тащат резерв, подсветка подбора уступает подсветке «куда можно бросить».
  const dragging = drag?.target != null || drag?.source === true;
  const dim = dragging ? drag?.target === "refused" || drag?.source === true : fit !== undefined && !fitOk;
  // Указатель с тем, что тащат, над этой карточкой. Считаем входы и выходы, а не смотрим
  // `relatedTarget`: Safari отдаёт его пустым, и плашка мигала бы на каждом дочернем элементе.
  const depth = useRef(0);
  const [over, setOver] = useState(false);
  // Перенос кончился (плашки нет) — сброс: отпустили за пределами карточек.
  if (over && !drag?.hover) {
    depth.current = 0;
    setOver(false);
  }
  const shown = (over && drag?.hover) || drag?.overlay || null;
  const asking = (kind === "waiting" || kind === "soon") && main && match !== null && model.others.length === 0;
  // Компаний за столом несколько — спрашивают «Список» и станция: кнопке карточки некого назвать.
  const paid = isToday && main?.state === "seated" && main.paid === true && model.others.length === 0;
  // Вопрос с кнопками занимает карточку: нижняя строка скрыта.
  const questioned = (asking || paid) && canAct;
  // Пропуск не заказан — карточка зовёт внимание, если её не выделяет что-то важнее
  // (опоздание, вопрос, подбор, перенос, открытое окно посадки, подсветка после действия).
  const passAlert = pass !== null && !pass.ordered && !questioned && model.alert === null && !fitOk && !selected && !dim && !flash && !dragging;
  // Пропуск отметили, пока карточка звала внимание: подсветка не обрывается, а гаснет
  // зелёным «выдохом».
  const exhale = usePassExhale(passAlert, pass?.ordered === true);
  const soon = isToday && soonFree(model);
  const fitLine = fitOk ? (
    <FooterLine icon={<Check />} className="font-medium text-brand">
      {/* Подбор «Скоро освободятся» подсвечивает сидящих — у них своё время. */}
      {kind === "seated" && model.freesAt ? <>Освободится в {model.freesAt.until}</> : <>Подходит на {fitRange}</>}
    </FooterLine>
  ) : null;
  // Сидят, до конца резерва ≤ 30 минут и дальше резервов нет — подсказать, что стол скоро свободен.
  const soonLine = soon && model.freesAt && !following ? (
    <FooterLine icon={<Hourglass />} className="text-emerald-700 dark:text-emerald-400">
      Освободится в {model.freesAt.until}
    </FooterLine>
  ) : null;

  // Нижняя строка: сведения (`info`) и постоянная кнопка (`action`). Кнопок при наведении
  // нет: стол нажимают (окно посадки или мини-карточка) или правой кнопкой — меню действий.
  // Пропуск важнее «скоро освободится» и следующего резерва: тот виден в мини-карточке
  // и в «Резервах».
  // Пропуск и кальян сразу — обе метки в одну строку, коротко («Пропуск», «Кальян»):
  // высота карточки та же, подробности — в подсказках.
  const marks = pass && hookah ? (
    <span className="flex min-w-0 items-center gap-1.5">
      <PassMark pass={pass} canToggle={canAct && interactive} />
      <HookahLine hookah={hookah} canToggle={canAct && interactive} compact />
    </span>
  ) : null;
  const passLine = marks ?? (pass ? <PassLine pass={pass} canToggle={canAct && interactive} /> : null);
  // Кальян к приходу — после пропуска (тот срочнее: гости уже у ворот).
  const hookahLine = hookah ? <HookahLine hookah={hookah} canToggle={canAct && interactive} /> : null;
  // Заказ на кассе: сведения, а не действие — после пропуска, до «скоро освободится» и «Дальше».
  // Посадка по кассе — только сумма: гости и время уже в теле карточки.
  const cashRow = main && isCashRow(main) ? main : null;
  const cashierLine = cashRow ? (
    <FooterLine icon={<ReceiptText />} className="tabular-nums text-foreground/80">
      <span data-tip={cashRow.cash.waiter ? `Официант: ${cashRow.cash.waiter}` : undefined}>{cashTotalText(cashRow.cash.total)}{following ? `, резерв ${formatClock(following.startMin)}` : ""}</span>
    </FooterLine>
  ) : model.cashier ? (
    <FooterLine icon={<ReceiptText />} className="text-foreground/80">
      <span data-tip={model.cashier.waiter ? `Официант: ${model.cashier.waiter}` : undefined}>{cashierCaption(model.cashier, following, nowMin, timezone)}</span>
    </FooterLine>
  ) : null;
  const info: ReactNode = fitLine ?? passLine ?? hookahLine ?? cashierLine ?? soonLine ?? (following ? <NextLine r={following} free={free} onOpen={interactive ? onOpen : null} /> : null);
  // Что сейчас в нижней строке — по смыслу: сменилось — строка мягко всплывает. Ключ пропуска
  // не зависит от отметки: «заказан» перетекает на месте (`PassLine`), а не всплывает заново.
  const infoKey = fitLine ? "fit" : marks ? `marks:${pass?.r.id}:${hookah?.r.id}` : passLine ? `pass:${pass?.r.id}` : hookahLine ? `hookah:${hookah?.r.id}` : cashierLine ? "cashier" : soonLine ? "soon" : following ? `next:${following.id}` : "none";
  let action: ReactNode = null;

  if (kind === "closed" && canAct && isToday && onReopen) {
    action = (
      <Button size="sm" variant="outline" className="h-8 shrink-0" status={reopening ? "pending" : undefined} onClick={stop(onReopen)}>
        Вернуть в работу
      </Button>
    );
  }
  if (paid && canAct) {
    action = (
      <>
        <Button size="sm" variant="outline" className="h-8 shrink-0" status={arriving ? "pending" : undefined} onClick={stop(() => onClose?.(main))}>
          Закрыть стол
        </Button>
        <Button size="sm" variant="ghost" className="ml-1 h-8 shrink-0" disabled={arriving} onClick={stop(() => onKeep?.(main))}>
          Ещё сидят
        </Button>
      </>
    );
  } else if (asking && canAct) {
    action = (
      <>
        <Button size="sm" variant="outline" className="h-8 shrink-0" status={arriving ? "pending" : undefined} onClick={stop(() => onArrive(main))}>
          Да, пришёл
        </Button>
        <Button size="sm" variant="ghost" className="ml-1 h-8 shrink-0" disabled={arriving} onClick={stop(() => onDecline?.(main))}>
          Нет
        </Button>
      </>
    );
  } else if (kind === "waiting" && main && canAct) {
    action = (
      <Button size="sm" variant="outline" className="h-8 shrink-0" status={arriving ? "pending" : undefined} onClick={stop(() => onArrive(main))}>
        Пришли
      </Button>
    );
  }

  return (
    <div
      role="group"
      aria-label={`Стол ${table.code}`}
      // Свободный стол нажимается кнопкой на всю карточку (`data-card-hit`, ниже): кнопки
      // внутри карточки (следующий резерв) лежат поверх неё, а не внутри — вложенных
      // кнопок нет. Остальные карточки — группа, фокус возвращается сюда после окна посадки.
      tabIndex={-1}
      onClick={clickable ? undefined : open ?? undefined}
      draggable={drag?.draggable || undefined}
      onDragStart={drag?.draggable ? drag.onDragStart : undefined}
      onDragEnd={drag?.draggable ? drag.onDragEnd : undefined}
      onDragEnter={drag ? (e) => {
        drag.onDragOver(e);
        depth.current += 1;
        if (!over && drag.hover) setOver(true);
      } : undefined}
      onDragOver={drag ? (e) => {
        drag.onDragOver(e);
        if (!over && drag.hover) setOver(true);
      } : undefined}
      onDragLeave={drag ? () => {
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      } : undefined}
      onDrop={drag ? (e) => {
        depth.current = 0;
        setOver(false);
        drag.onDrop(e);
      } : undefined}
      className={cn(
        "group relative flex h-full flex-col rounded-lg border bg-card shadow-sm",
        "transition-[transform,box-shadow,border-color,background-color,opacity] duration-300 ease-[var(--ease-soft)]",
        // Постоянный слой: без него браузер выносит карточку в слой только на время подъёма,
        // соседей справа и снизу (их перекрывает тень) — вместе с ней, и они сдвигаются на
        // долю пикселя при каждом наведении (замечание 30.11.2026).
        "md:will-change-transform",
        "outline-none focus-visible:ring-2 focus-visible:ring-ring",
        "has-[[data-card-hit]:focus-visible]:ring-2 has-[[data-card-hit]:focus-visible]:ring-ring",
        // Действия — только с мышью на широком экране; на телефоне карточка не нажимается.
        clickable && !dim && "md:cursor-pointer md:hover:-translate-y-0.5 md:hover:shadow-md md:active:translate-y-0",
        clickable && dim && "md:cursor-pointer",
        open && "cursor-pointer md:hover:-translate-y-0.5 md:hover:shadow-md md:active:translate-y-0",
        model.alert === "warning" && "border-amber-500/50",
        model.alert === "danger" && "border-destructive/40",
        kind === "closed" && "border-dashed bg-transparent shadow-none",
        drag?.draggable && "cursor-grab active:cursor-grabbing",
        // «Акцент»: занятый стол подкрашен цветом статуса, слева — полоса.
        variant === "accent" && !free && kind !== "closed" && ACCENT[model.tone],
        // Пропуск не заказан: ореол всегда, рамка и фон — только в «Классике» (в «Акценте» фон — цвет статуса).
        passAlert && "hall-pass-attention",
        // Фон — наложением поверх `bg-card` (класс bg-* tailwind-merge снял бы фон карточки).
        passAlert && variant !== "accent" && "border-amber-500/60 [background-image:linear-gradient(rgb(245_158_11/0.04),rgb(245_158_11/0.04))]",
        exhale && "hall-pass-exhale",
        ((fitOk && !dragging) || selected || drag?.target === "ok") && "border-brand ring-2 ring-brand/15",
        drag?.target === "soon" && "border-amber-500 ring-2 ring-amber-500/20",
        dim && "opacity-40 shadow-none",
        flash === "brand" && "ring-4 ring-brand/30",
        // «Закрыть стол»: стол освободился — зелёная вспышка.
        flash === "success" && "ring-4 ring-emerald-500/35",
      )}
    >
      {clickable && (
        <button
          type="button"
          data-card-hit
          aria-label={`Стол ${table.code}, ${model.label.toLowerCase()} — ${canSeat ? "разместить" : "резерв"}`}
          onClick={activate}
          className="absolute inset-0 z-0 rounded-lg outline-none md:cursor-pointer"
        />
      )}
      {/* Шапка всегда в одну строку: название стола уступает место статусу. */}
      <div className={cn("flex items-end gap-2 px-4", variant === "accent" ? "h-12" : "h-11")}>
        <span className={cn("min-w-5 shrink-0 font-bold leading-none tracking-tight", variant === "accent" ? "text-2xl" : "text-xl")}>{table.code}</span>
        <span className="min-w-0 flex-1 truncate text-sm leading-none text-muted-foreground">{table.name}</span>
        {/* Сменился статус (свободен → скоро придут → сидят) — бейдж мягко всплывает.
            Ключ по виду статуса, не по тексту: «Опаздывают 12 → 13 мин» не дёргается. */}
        <StatusBadge key={model.status} tone={model.tone} className="hall-swap shrink-0 whitespace-nowrap">
          {model.label}
        </StatusBadge>
      </div>

      <div className="h-[92px] min-w-0 px-4 pt-3.5">
        {model.others.length > 0 ? (
          <SharedBody model={model} nowMin={nowMin} onOpen={onOpen} onRowMenu={onRowMenu} />
        ) : (
          <CardBody
            model={model}
            onOpen={openName}
            reason={table.closedReason}
            question={paid ? "Стол рассчитан. Закрыть?" : asking ? `На кассе открыт заказ${match.openedMin === null ? "" : ` в ${formatClock(match.openedMin)}`}. Это он?` : null}
          />
        )}
      </div>

      <CardFooter info={questioned ? null : info} infoKey={infoKey} action={action} quiet={free} />
      {shown && <DropOverlay {...shown} />}
    </div>
  );
}

/**
 * Плашка поверх карточки (как «тень» и запрет в графике, docs/design-system.md «Перетаскивание
 * в сетке»): лежит поверх, высота карточки не меняется. Отказ базы — `role="alert"`.
 */
function DropOverlay({ tone, text }: { tone: "ok" | "soon" | "refused" | "error"; text: string }) {
  return (
    <div
      role={tone === "error" ? "alert" : undefined}
      aria-hidden={tone === "error" ? undefined : true}
      className={cn(
        "pointer-events-none absolute inset-1.5 z-[1] flex items-center justify-center rounded-md border-2 border-dashed bg-background/90 px-4 text-center text-sm font-medium leading-snug",
        tone === "ok" ? "border-brand/70 text-brand"
          : tone === "soon" ? "border-amber-500/70 text-amber-700 dark:text-amber-400"
            : "border-destructive/60 text-destructive",
        tone === "error" && "motion-step-in",
      )}
    >
      {text}
    </div>
  );
}

function stop(fn: () => void) {
  return (e: MouseEvent) => {
    e.stopPropagation();
    fn();
  };
}

function CardBody({ model, onOpen, reason, question }: {
  model: TableCardModel<HallDayReservation>;
  onOpen: (() => void) | null;
  /** Почему стол сегодня не используется. */
  reason?: string | null;
  /** «Это он?» — вместо пожеланий. */
  question?: string | null;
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
  if (kind === "free" || kind === "cashier") return null;
  if (!main) return null;
  const guest = main.guest;

  let avatar: ReactNode;
  let meta: ReactNode;
  if (kind === "seated" && timer) {
    const ring = timer.over ? "danger" : timer.ending ? "warning" : "normal";
    avatar = (
      <TimeRing progress={timer.progress} tone={ring}>
        <GuestAvatar guest={guest} />
      </TimeRing>
    );
    meta = (
      <>
        {isCashRow(main) ? (main.partySize > 0 ? `${guestCount(main.partySize)}, с ` : "гостей не указано, с ") : <>{guestCount(main.partySize)} ·{" "}</>}
        <span className={cn("tabular-nums", timer.ending && "text-amber-700 dark:text-amber-400", timer.over && "text-destructive")}>
          {formatClock(main.arrivedMin ?? main.startMin)}
          {!isCashRow(main) && <>–{timer.until}{timer.overBy && <b className="font-semibold"> {timer.overBy}</b>}</>}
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
          {isCashRow(main) ? (
            <p className="text-[15px] font-semibold leading-tight">Гость не указан</p>
          ) : (
            <GuestName guest={guest} onOpen={onOpen} event={isEvent(main)} />
          )}
          <p className="truncate text-[13px] text-muted-foreground">{meta}</p>
        </div>
      </div>
      {question ? (
        <p className="mt-1 pl-14 text-[13px] font-medium leading-snug">{question}</p>
      ) : main.wishes && (
        // Тесно: имя в две строки + строка гостей + пожелания должны уложиться в тело 92 px.
        <p className="mt-1 flex min-w-0 items-center gap-1.5 pl-14 text-[13px] leading-snug text-muted-foreground" data-tip={main.wishes}>
          <MessageSquare className="size-3.5 shrink-0" aria-label="Пожелания" />
          <span className="truncate">{main.wishes}</span>
        </p>
      )}
    </div>
  );
}

/**
 * За столом несколько компаний (499) — карточка той же высоты: две компании двумя
 * короткими строками, три и больше — первая и «ещё 2 компании». Строка открывает
 * резерв своей компании, правая кнопка — её действия.
 */
function SharedBody({ model, nowMin, onOpen, onRowMenu }: {
  model: TableCardModel<HallDayReservation>;
  nowMin: number;
  onOpen: (r: HallDayReservation) => void;
  onRowMenu?: (e: MouseEvent, r: HallDayReservation) => void;
}) {
  const all = model.main ? [model.main, ...model.others] : model.others;
  const shown = all.length > 2 ? all.slice(0, 1) : all;
  const rest = all.slice(shown.length);
  return (
    <div className="-mt-1.5 flex min-w-0 flex-col gap-1">
      {shown.map((r) => {
        // Забытые гости прошлого дня — с датой, иначе их не отличить от сегодняшних.
        const day = r.carriedFrom ? `${r.carriedFrom.slice(8)}.${r.carriedFrom.slice(5, 7)}, ` : "";
        const since = `${day}${formatClock(r.arrivedMin ?? r.startMin)}`;
        // Прошлый день и незакрытый стол — без «сейчас»: только с какого времени сидят.
        const timer = model.kind === "seated" ? seatedTimer(r, nowMin) : null;
        return (
          <button
            key={r.id}
            type="button"
            onClick={stop(() => onOpen(r))}
            onContextMenu={onRowMenu ? (e) => onRowMenu(e, r) : undefined}
            className="group/row relative z-[1] flex min-w-0 items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex size-9 shrink-0 items-center justify-center">
              <GuestAvatar guest={r.guest} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block break-words text-[13px] font-semibold leading-tight transition-colors group-hover/row:text-brand">
                {r.guest ? firstName(r.guest) : NO_GUEST}
              </span>
              <span className="block text-xs leading-tight tabular-nums text-muted-foreground">
                {guestCount(r.partySize)}, {timer ? (
                  <span className={cn(timer.ending && "text-amber-700 dark:text-amber-400", timer.over && "text-destructive")}>
                    {since}–{timer.until}
                  </span>
                ) : `с ${since}`}
              </span>
            </span>
          </button>
        );
      })}
      {rest.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              onClick={(e) => e.stopPropagation()}
              className="relative z-[1] h-9 self-start rounded-md pl-12 text-[13px] text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              ещё {countRu(rest.length, "компания", "компании", "компаний")}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56" onClick={(e) => e.stopPropagation()}>
            {rest.map((r) => (
              <DropdownMenuItem key={r.id} onSelect={() => onOpen(r)}>
                {r.guest ? firstName(r.guest) : NO_GUEST}, {guestCount(r.partySize)}, с {formatClock(r.arrivedMin ?? r.startMin)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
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
 * Нижняя строка — одной высоты у всех карточек: сведения слева (следующий резерв,
 * итог подбора), постоянная кнопка («Пришли», «Вернуть в работу») — справа.
 * `quiet` — свободный стол: без черты, пока строка пустая.
 */
function CardFooter({ info, infoKey, action, quiet }: { info: ReactNode; infoKey: string; action: ReactNode; quiet: boolean }) {
  const empty = !info && !action;
  return (
    <div
      className={cn(
        "mt-auto flex h-12 shrink-0 items-center gap-3 overflow-hidden border-t px-4 text-[13px] text-muted-foreground",
        quiet && empty ? "border-transparent" : "border-border/60",
        action && "md:pr-3",
      )}
    >
      {/* Сведения слева, постоянная кнопка — в правом конце строки. */}
      <div key={infoKey} className="hall-swap flex min-w-0 flex-1">{info}</div>
      {action && <div className="hidden shrink-0 md:flex">{action}</div>}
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

/**
 * Квадратик отметки пропуска: галочка прорисовывается штрихом (`stroke-dashoffset`),
 * рамка и заливка перетекают из янтарной в зелёную. Отметка — 500 мс по `--ease-soft`
 * (штрих 420 мс с задержкой 100 мс), снятие — 150–200 мс `ease-in`. Общий для карточки
 * стола (`PassLine`) и мини-карточки резерва (`PassItem`); `size` — 12 или 16 px.
 */
export function PassBox({ on, size = "sm" }: { on: boolean; size?: "sm" | "md" }) {
  const timing = on ? "duration-500 ease-[var(--ease-soft)]" : "duration-200 ease-in";
  return (
    <span
      aria-hidden
      className={cn(
        "relative flex shrink-0 items-center justify-center border transition-[border-color,background-color]",
        size === "md" ? "size-4 rounded-[4px]" : "size-3 rounded-[3px]",
        timing,
        on ? "border-emerald-600/50 bg-emerald-500/15 dark:border-emerald-400/50" : "border-amber-600/60 dark:border-amber-400/60",
      )}
    >
      <svg viewBox="0 0 12 12" className="size-full" fill="none">
        <path
          d="M2.75 6.25 5 8.5 9.25 3.75"
          stroke="currentColor"
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
          pathLength={1}
          strokeDasharray={1}
          strokeDashoffset={on ? 0 : 1}
          className={cn(
            "transition-[stroke-dashoffset]",
            on ? "delay-100 duration-[420ms] ease-[var(--ease-draw)]" : "duration-150 ease-in",
          )}
        />
      </svg>
    </span>
  );
}

/** Сколько длится зелёный «выдох» рамки после отметки (`.hall-pass-exhale`). */
const PASS_EXHALE_MS = 800;

/**
 * Подсветка «закажите пропуск» сменилась отметкой «заказан» — на `PASS_EXHALE_MS`
 * карточка получает «выдох». Первый показ и снятие отметки не анимируются.
 */
function usePassExhale(alert: boolean, ordered: boolean): boolean {
  const wasAlert = useRef(alert);
  const [exhale, setExhale] = useState(false);
  useEffect(() => {
    const was = wasAlert.current;
    wasAlert.current = alert;
    if (!(was && !alert && ordered)) return;
    setExhale(true);
    const t = window.setTimeout(() => setExhale(false), PASS_EXHALE_MS);
    return () => window.clearTimeout(t);
  }, [alert, ordered]);
  return exhale;
}

/**
 * Пропуск — заметка в нижней строке (сведения слева), в одну строку, не теснит «Пришли».
 * Не заказан — янтарная метка с квадратиком: «Заказать пропуск · А123ВС77» (номера
 * обрезаются первыми, целиком — в подсказке); нажатие отмечает «заказан». Заказан —
 * тихая зелёная «✓ Пропуск заказан» без номеров; нажатие снимает отметку. Без права
 * или на телефоне — тот же вид, но не нажимается.
 *
 * Переход (docs/motion.md): галочка прорисовывается штрихом, подложка меняет цвет и
 * плавно сжимается до новой подписи, подписи сменяются кроссфейдом со сдвигом по
 * вертикали — ~500 мс по `--ease-soft`. Снятие — короче (200 мс, ease-in), без «выдоха».
 * При «Уменьшить движение» глобальное правило обнуляет длительности — остаётся смена цвета.
 */
function PassLine({ pass, canToggle }: { pass: CardPass; canToggle: boolean }) {
  const plates = pass.plates.join(", ");
  const on = pass.ordered;
  const head = pass.forTime ? `К ${pass.forTime} · ` : "";
  const tip = on
    ? `${head}${passText(pass.plates, true)}${canToggle ? " · нажмите, чтобы снять отметку" : ""}`
    : `${head}${passText(pass.plates, false)}${canToggle ? " · нажмите, когда заказали" : ""}`;
  // Подложка — по ширине видимой подписи: подписи лежат в одной ячейке, и кнопка шириной
  // с большую из них, а цветная подложка сжимается и растёт вместе с текстом.
  const orderRef = useRef<HTMLSpanElement>(null);
  const doneRef = useRef<HTMLSpanElement>(null);
  const [labelW, setLabelW] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = (on ? doneRef : orderRef).current;
    if (!el) return;
    // 0 — подпись ещё не разложена (скрытая вкладка, первый кадр): тогда подложка во
    // всю кнопку, а `ResizeObserver` поправит, когда страница отрисуется.
    const measure = () => setLabelW(el.offsetWidth || null);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
    // canToggle: после гидратации обёртка из <span> становится <button>, подписи
    // пересоздаются — мерить нужно новые узлы.
  }, [on, plates, canToggle]);
  // Открытие медленнее закрытия: отметка — 500 мс по мягкой кривой, снятие — 200 мс.
  const timing = on ? "duration-500 ease-[var(--ease-soft)]" : "duration-200 ease-in";
  const label = "col-start-1 row-start-1 inline-flex min-w-0 max-w-full items-center justify-self-start whitespace-nowrap transition-[opacity,transform]";

  const body = (
    <>
      <span
        aria-hidden
        className={cn(
          "absolute inset-y-0 left-0 rounded-md transition-[width,background-color]",
          timing,
          on ? "bg-emerald-500/10" : "bg-amber-500/10 group-hover/pass:bg-amber-500/15",
        )}
        // px-2 (16) + квадратик (12) + зазор (6)
        style={{ width: labelW === null ? "100%" : `${labelW + 34}px` }}
      />
      <PassBox on={on} />
      <span className="relative grid min-w-0">
        <span
          ref={orderRef}
          aria-hidden={on}
          className={cn(label, timing, on ? "-translate-y-1.5 opacity-0" : "translate-y-0 opacity-100")}
        >
          <span className="shrink-0">{pass.forTime ? `Пропуск к ${pass.forTime}` : "Заказать пропуск"}</span>
          {plates && <span className="min-w-0 truncate tabular-nums opacity-80">&nbsp;· {plates}</span>}
        </span>
        <span
          ref={doneRef}
          aria-hidden={!on}
          className={cn(label, timing, on ? "translate-y-0 opacity-100" : "translate-y-1.5 opacity-0")}
        >
          {pass.forTime ? `Пропуск к ${pass.forTime} заказан` : "Пропуск заказан"}
        </span>
      </span>
    </>
  );
  const look = cn(
    "group/pass relative flex h-7 min-w-0 max-w-full items-center gap-1.5 px-2 text-xs font-medium transition-colors",
    timing,
    on ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400",
  );
  if (!canToggle) {
    return <span className={look} data-tip={tip}>{body}</span>;
  }
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-label={on ? "Пропуск заказан — снять отметку" : `Отметить: пропуск заказан${plates ? ` (${plates})` : ""}`}
      data-tip={tip}
      disabled={pass.busy}
      onClick={stop(() => pass.onToggle(!on))}
      className={cn(look, "rounded-md outline-none focus-visible:ring-2 focus-visible:ring-brand/30 disabled:cursor-default")}
    >
      {body}
    </button>
  );
}

/**
 * Метка-галочка нижней строки: квадратик, значок и подпись на подложке — янтарная, пока не
 * отмечено, зелёная после. Общая для кальяна и короткого пропуска (когда нужны оба).
 * Без права или на телефоне — тот же вид, не нажимается.
 */
function MarkToggle({ on, busy, canToggle, icon, label, tip, ariaLabel, onToggle }: {
  on: boolean; busy: boolean; canToggle: boolean; icon: ReactNode; label: string; tip: string; ariaLabel: string;
  onToggle: (next: boolean) => void;
}) {
  const look = cn(
    "relative flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-md px-2 text-xs font-medium [&_svg]:size-3.5 [&_svg]:shrink-0",
    on ? "transition-colors duration-500 ease-[var(--ease-soft)]" : "transition-colors duration-200 ease-in",
    on ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-amber-500/10 text-amber-700 dark:text-amber-400",
  );
  const body = (
    <>
      <PassBox on={on} />
      {icon}
      <span className="truncate">{label}</span>
    </>
  );
  if (!canToggle) return <span className={look} data-tip={tip}>{body}</span>;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-label={ariaLabel}
      data-tip={tip}
      disabled={busy}
      onClick={stop(() => onToggle(!on))}
      className={cn(look, "z-[1] outline-none focus-visible:ring-2 focus-visible:ring-brand/30 disabled:cursor-default", on ? "hover:bg-emerald-500/15" : "hover:bg-amber-500/15")}
    >
      {body}
    </button>
  );
}

/**
 * «Кальян к приходу» — заметка в нижней строке, как пропуск: квадратик и подпись («Кальян к
 * 22:00» — у следующих гостей стола), что приготовить — в подсказке. Нажатие — «передан
 * мастеру» (та же отметка, что «Передал(а)» на станции), повторное — снять (плашка станции
 * вернётся). Пока гостей ждут, переданный остаётся тихой зелёной заметкой; гости сели —
 * переданный уходит с карточки. `compact` — рядом с пропуском: «Кальян».
 */
function HookahLine({ hookah, canToggle, compact = false }: { hookah: CardHookah; canToggle: boolean; compact?: boolean }) {
  const on = hookah.handed;
  const mix = hookahMixText(hookah.r.hookah?.mix);
  const head = hookah.forTime ? `Кальян к ${hookah.forTime}` : "Кальян к приходу";
  const label = compact ? "Кальян" : on ? (hookah.forTime ? `${head} передан` : "Кальян передан") : head;
  const tip = `${compact ? `${head} · ` : ""}Что приготовить: ${mix}${on ? " · передан мастеру" : ""}${canToggle ? (on ? " · нажмите, чтобы снять отметку" : " · нажмите, когда передали мастеру") : ""}`;
  return (
    <MarkToggle
      on={on}
      busy={hookah.busy}
      canToggle={canToggle}
      icon={<Flame aria-hidden />}
      label={label}
      tip={tip}
      ariaLabel={on ? "Кальян передан мастеру — снять отметку" : `Отметить: кальян передан мастеру (${mix})`}
      onToggle={hookah.onToggle}
    />
  );
}

/** Пропуск коротко — рядом с кальяном: «Пропуск», номера и время — в подсказке. */
function PassMark({ pass, canToggle }: { pass: CardPass; canToggle: boolean }) {
  const on = pass.ordered;
  const head = pass.forTime ? `К ${pass.forTime} · ` : "";
  const tip = `${head}${passText(pass.plates, on)}${canToggle ? (on ? " · нажмите, чтобы снять отметку" : " · нажмите, когда заказали") : ""}`;
  return (
    <MarkToggle
      on={on}
      busy={pass.busy}
      canToggle={canToggle}
      icon={<SquareParking aria-hidden />}
      label="Пропуск"
      tip={tip}
      ariaLabel={on ? "Пропуск заказан — снять отметку" : "Отметить: пропуск заказан"}
      onToggle={pass.onToggle}
    />
  );
}

/**
 * Следующий резерв стола: у занятого — «Дальше 20:00 · …», у свободного — «Резерв в 20:00 · …».
 * Вся строка — кнопка: открывает этот резерв (а не резерв сидящих и не окно посадки).
 */
function NextLine({ r, free, onOpen }: { r: HallDayReservation; free: boolean; onOpen: ((r: HallDayReservation) => void) | null }) {
  const text = (
    <FooterLine icon={<Clock />}>
      {free ? "Резерв в" : "Дальше"} <b className="font-semibold tabular-nums text-foreground">{formatClock(r.startMin)}</b> ·{" "}
      {firstName(r.guest)}, {guestCount(r.partySize)}
    </FooterLine>
  );
  const line = onOpen ? (
    <button
      type="button"
      onClick={stop(() => onOpen(r))}
      className="relative z-[1] flex min-w-0 rounded-sm text-left outline-none transition-colors hover:text-brand focus-visible:ring-2 focus-visible:ring-ring [&_b]:transition-colors [&:hover_b]:text-brand"
    >
      {text}
    </button>
  ) : text;
  if (!isEvent(r)) return line;
  // Следующий резерв — мероприятие: пометка в той же строке (высота карточки та же).
  return (
    <span className="flex min-w-0 items-center gap-2">
      {line}
      <EventMark />
    </span>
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
function GuestName({ guest, onOpen, event = false }: {
  guest: HallGuest | null;
  onOpen?: (() => void) | null;
  /** Резерв на несколько столов — пометка «Мероприятие» в той же строке (высота карточки не меняется). */
  event?: boolean;
}) {
  const label = guest?.name ?? NO_GUEST;
  // Наведение на имя заранее грузит карточку гостя: нажатие откроет её без ожидания.
  const prefetch = useGuestPrefetch(onOpen ? guest?.id : null);
  return (
    <div className="flex min-w-0 items-center gap-1">
      {onOpen ? (
        // Имя — до двух строк (дальше многоточие, целиком — в подсказке); ограничение строк —
        // на вложенном span: `-webkit-box` у самой кнопки ведёт себя по-разному (Safari).
        <button
          type="button"
          data-tip={label}
          onClick={stop(onOpen)}
          {...prefetch}
          className="min-w-0 rounded-sm text-left text-sm font-semibold leading-tight outline-none transition-colors hover:text-brand focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="line-clamp-2 break-words">{label}</span>
        </button>
      ) : (
        <span className="min-w-0 line-clamp-2 break-words text-sm font-semibold leading-tight" data-tip={label}>{label}</span>
      )}
      {guest && <GuestMarks guest={guest} late />}
      {event && <EventMark />}
    </div>
  );
}

/**
 * Пометка «Мероприятие» у резерва на несколько столов: карточка стола, «Список», таймлайн.
 * `tip: false` — внутри элемента со своей подсказкой (плашка таймлайна): вложенная
 * подсказка перехватила бы внешнюю. `icon` — значок перед словом: на короткой плашке
 * слово ужимается, значок остаётся.
 */
export function EventMark({ className, tip = true, icon = false }: { className?: string; tip?: boolean; icon?: boolean }) {
  return (
    <StatusBadge
      tone="neutral"
      tip={tip ? "Резерв на несколько столов" : undefined}
      icon={icon ? <PartyPopper aria-hidden /> : undefined}
      className={cn("shrink-0", className)}
    >
      Мероприятие
    </StatusBadge>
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

/**
 * Справа в строке найденного гостя (поиск гостя, окно посадки): статус и «Опаздывает».
 * Статус — без «Активного», «Разового» и «Нового» (рядом подпись о визитах).
 */
export function GuestHitBadges({ guest, lateTip }: { guest: HallGuest; lateTip?: string }) {
  const status = hallGuestStatus(guest.stats, true);
  if (!status && !guest.flags.oftenLate) return null;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {status && <GuestStatusBadge status={status} />}
      {guest.flags.oftenLate && (
        <StatusBadge tone="warning" icon={<Clock />} tip={lateTip}>
          Опаздывает
        </StatusBadge>
      )}
    </span>
  );
}

/** Статус выбранного гостя рядом с именем — те же правила, что в строке поиска. */
export function GuestHitStatus({ guest }: { guest: HallGuest }) {
  const status = hallGuestStatus(guest.stats, true);
  return status ? <GuestStatusBadge status={status} className="ml-1 shrink-0" /> : null;
}

/**
 * Подсказка о госте в «Резервах» (поиск гостя, окно посадки, панель резерва): любимые столы и
 * «Обычно: …», каждая строка переносится, а не обрезается. `favourites={false}` — когда любимые
 * столы уже показаны рядом в «Что важно знать». Сказать нечего — ничего не рисуем.
 */
export function GuestBriefLine({ guest, favourites = true, className }: {
  guest: Pick<HallGuest, "stats" | "favTableIds">;
  favourites?: boolean;
  className?: string;
}) {
  const { day } = useHall();
  const codes = favourites
    ? guest.favTableIds.map((id) => day.tables.find((t) => t.id === id)?.code).filter((c): c is string => !!c)
    : [];
  const lines = guestBriefLines(guest.stats.brief, codes);
  if (!lines.length) return null;
  return (
    <span className={cn("block break-words text-xs text-muted-foreground", className)}>
      {lines.map((line) => <span key={line} className="block">{line}</span>)}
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
            // При появлении (гости только сели) кольцо прорисовывается от нуля до своей доли.
            "hall-ring-draw transition-[stroke-dashoffset,stroke] duration-700 ease-[var(--ease-soft)]",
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
