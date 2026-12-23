"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { LogOut, MonitorSmartphone, Send, Sparkles, UserCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { IconTooltip } from "@/components/ui/icon-tooltip";
import { PersonAvatar } from "@/components/people/person-avatar";
import { useSidebar } from "@/components/ui/sidebar";
import { takeArrival, type WorkstationArrival } from "@/lib/workstation/arrival";
import { useEndWork } from "./use-end-work";
import { useWorkstationHeartbeat } from "./use-workstation-heartbeat";
import { useOpenCheckIn, useOpenStationNews, useWorkstationInfo } from "./workstation-mode";

/** Полёт аватара с экрана приветствия в аватар меню (макет `toHall()`). */
const FLIGHT_MS = 700;
/** Проявление имени после посадки. */
const NAME_IN_MS = 400;
const EASE_SOFT = "cubic-bezier(0.32, 0.72, 0, 1)";

/**
 * Сигнал присутствия станции. Смонтирован в dashboard-layout на всё время
 * входа станции: подвал меню на телефоне живёт в выезжающей панели и
 * размонтируется, когда она закрыта.
 */
export function StationPresence() {
  useWorkstationHeartbeat();
  return null;
}

/**
 * Шапка меню на станции: где мы. Вместо переключателя заведений —
 * заведение у станции одно (дизайн станции §2); не нажимается. Под ней —
 * «Отметить приход» (в свёрнутом меню — иконка с подсказкой; на телефоне —
 * в выезжающем меню): ПИН сотрудника отмечает его приход, не меняя того,
 * кто работает за станцией.
 */
export function StationSidebarHeader({ collapsed }: { collapsed: boolean }) {
  const station = useWorkstationInfo();
  const openCheckIn = useOpenCheckIn();
  const { isMobile, setOpenMobile } = useSidebar();
  if (!station || !openCheckIn) return null;
  const place = [station.stationName, station.venueName].filter(Boolean).join(" · ");
  const startCheckIn = () => {
    // На телефоне меню — выезжающая панель: закрываем, окно встаёт поверх экрана.
    if (isMobile) setOpenMobile(false);
    openCheckIn();
  };
  if (collapsed) {
    return (
      <div className="flex flex-col items-center gap-2">
        <IconTooltip label="Рабочая станция" description={place} side="right">
          <div
            role="img"
            aria-label={`Рабочая станция: ${place}`}
            className="flex aspect-square size-10 items-center justify-center rounded-[10px] bg-primary text-primary-foreground"
          >
            <MonitorSmartphone className="h-[18px] w-[18px]" />
          </div>
        </IconTooltip>
        <IconTooltip label="Отметить приход" side="right">
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Отметить приход"
            className="size-10"
            onClick={startCheckIn}
          >
            <UserCheck className="size-[18px]" />
          </Button>
        </IconTooltip>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 p-2">
        <div className="flex aspect-square size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <MonitorSmartphone className="h-4 w-4" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-0">
          <span className="truncate text-[13px] font-bold leading-tight">Рабочая станция</span>
          {place && (
            <span className="truncate text-xs leading-tight text-muted-foreground">{place}</span>
          )}
        </div>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-full"
        onClick={startCheckIn}
      >
        <UserCheck className="size-4" />
        Отметить приход
      </Button>
    </div>
  );
}

/**
 * «Что нового» — отдельной строкой над подвалом (высота подвала не меняется).
 * Нет обновлений — нет и кнопки.
 */
export function StationSidebarNews({ collapsed }: { collapsed: boolean }) {
  const openNews = useOpenStationNews();
  const { isMobile, setOpenMobile } = useSidebar();
  if (!openNews) return null;
  const start = () => {
    if (isMobile) setOpenMobile(false);
    openNews();
  };
  if (collapsed) {
    return (
      <div className="flex justify-center pb-2">
        <IconTooltip label="Что нового" side="right">
          <Button type="button" variant="ghost" size="icon" aria-label="Что нового" onClick={start}>
            <Sparkles className="size-[18px]" />
          </Button>
        </IconTooltip>
      </div>
    );
  }
  return (
    <div className="px-2 pb-2">
      <Button type="button" variant="ghost" size="sm" className="w-full justify-start text-muted-foreground" onClick={start}>
        <Sparkles className="size-4" />
        Что нового
      </Button>
    </div>
  );
}

/**
 * «Подключите Telegram с телефона» — над подвалом (его высота не меняется), тому,
 * у кого Telegram не подключён. Не кнопка: на общем компьютере его не подключают.
 */
export function StationTelegramReminder({ collapsed }: { collapsed: boolean }) {
  const station = useWorkstationInfo();
  if (!station?.remindTelegram) return null;
  const title = "Подключите Telegram с телефона";
  const hint = "Кнопка есть в вашем профиле";
  if (collapsed) {
    return (
      <div className="flex justify-center pb-2">
        <IconTooltip label={title} description={hint} side="right">
          <div
            role="img"
            aria-label={`${title}. ${hint}`}
            className="flex size-10 items-center justify-center rounded-md bg-brand/10 text-brand"
          >
            <Send className="size-[18px]" />
          </div>
        </IconTooltip>
      </div>
    );
  }
  return (
    <div className="px-2 pb-2">
      <div className="flex items-start gap-2 rounded-md bg-brand/10 px-3 py-2">
        <Send className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
        <div className="min-w-0">
          <p className="text-[13px] font-medium leading-tight">{title}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
        </div>
      </div>
    </div>
  );
}

/**
 * Подвал меню на станции: кто вошёл («Работает сейчас») и выход на виду —
 * квадратная кнопка справа с подсказкой «Завершить работу».
 *
 * Экран на станции не блокируется, поэтому аватар с именем вошедшего — то,
 * что не даёт следующему за стойкой работать под чужим именем (дизайн
 * станции, §2–3). Меню профиля здесь нет: единственный выход — эта кнопка.
 * Сразу после входа по ПИНу сюда прилетает аватар с экрана приветствия.
 */
export function StationSidebarFooter({ collapsed }: { collapsed: boolean }) {
  const station = useWorkstationInfo();
  const { pending, end } = useEndWork();
  const avatarRef = useRef<HTMLSpanElement>(null);
  const nameRef = useRef<HTMLSpanElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  useArrivalFlight(avatarRef, nameRef);
  if (!station) return null;
  const name = station.userName || "Сотрудник";

  if (collapsed) {
    // Свёрнутое меню: только аватар, как у обычного профиля; кто вошёл и
    // выход — во всплывающем окне. Подвал той же высоты, что развёрнутый.
    return (
      <Popover open={menuOpen} onOpenChange={setMenuOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`Работает: ${name}`}
            className="mx-auto inline-flex shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span ref={avatarRef} className="inline-flex">
              <PersonAvatar name={name} src={station.avatarUrl} interactive={false} />
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" side="right" sideOffset={12} className="w-[240px] p-1.5">
          <div className="flex items-center gap-2.5 px-2 py-1.5">
            <PersonAvatar name={name} src={station.avatarUrl} interactive={false} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="line-clamp-2 break-words text-sm font-semibold leading-tight">{name}</span>
              <span className="truncate text-xs leading-tight text-muted-foreground">Работает сейчас</span>
            </span>
          </div>
          <div className="my-1 h-px bg-border" />
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              setMenuOpen(false);
              end();
            }}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] font-medium transition-colors hover:bg-accent disabled:opacity-50"
          >
            <LogOut className="size-4" />
            Завершить работу
          </button>
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <div className="flex w-full items-center gap-2.5">
      <span ref={avatarRef} className="inline-flex shrink-0">
        <PersonAvatar name={name} src={station.avatarUrl} interactive={false} />
      </span>
      <span ref={nameRef} className="flex min-w-0 flex-1 flex-col">
        <span className="line-clamp-2 break-words text-sm font-semibold leading-tight">{name}</span>
        <span className="truncate text-xs leading-tight text-muted-foreground">Работает сейчас</span>
      </span>
      <IconTooltip label="Завершить работу" side="top">
        <button
          type="button"
          aria-label="Завершить работу"
          disabled={pending}
          onClick={end}
          className="inline-flex size-9 shrink-0 items-center justify-center rounded-md border border-input bg-background text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
        >
          <LogOut className="size-4" />
        </button>
      </IconTooltip>
    </div>
  );
}

/**
 * Телефон: меню спрятано в выезжающей панели, поэтому кто вошёл и выход
 * дублируются в верхней панели. На компьютере не показывается — там это
 * подвал меню.
 */
export function StationTopbarPerson() {
  const station = useWorkstationInfo();
  const { pending, end } = useEndWork();
  const avatarRef = useRef<HTMLSpanElement>(null);
  useArrivalFlight(avatarRef, null);
  if (!station) return null;
  const name = station.userName || "Сотрудник";
  return (
    <div className="flex shrink-0 items-center gap-1 md:hidden">
      <span ref={avatarRef} className="inline-flex" role="img" aria-label={`Работает: ${name}`}>
        <PersonAvatar name={name} src={station.avatarUrl} size="md" interactive={false} />
      </span>
      <button
        type="button"
        aria-label="Завершить работу"
        disabled={pending}
        onClick={end}
        className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
      >
        <LogOut className="h-[18px] w-[18px]" />
      </button>
    </div>
  );
}

/**
 * «Прилёт» аватара: флаг с экрана приветствия читается один раз при
 * монтировании. Копия круга встаёт туда, где он был на экране приветствия,
 * и уезжает в место аватара (transform — без перекладки вёрстки); после
 * посадки аватар появляется, имя (если есть) проявляется сдвигом.
 *
 * Флаг забирает только видимый аватар: на компьютере верхний дубль скрыт,
 * на телефоне скрыто меню, — иначе полёт ушёл бы в невидимое место.
 * Без флага или при `prefers-reduced-motion` всё просто стоит на месте.
 */
function useArrivalFlight(
  avatarRef: React.RefObject<HTMLSpanElement | null>,
  nameRef: React.RefObject<HTMLSpanElement | null> | null,
) {
  // Флаг читается (и стирается) один раз на экземпляр: в StrictMode эффект
  // запускается дважды, и второй запуск иначе нашёл бы флаг уже стёртым.
  const arrivalRef = useRef<WorkstationArrival | null | undefined>(undefined);
  useLayoutEffect(() => {
    const avatar = avatarRef.current;
    if (!avatar) return;
    const target = avatar.getBoundingClientRect();
    if (!target.width) return;
    if (arrivalRef.current === undefined) arrivalRef.current = takeArrival();
    const arrival = arrivalRef.current;
    if (!arrival) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const name = nameRef?.current ?? null;

    avatar.style.opacity = "0";
    if (name) name.style.opacity = "0";
    const flyer = createFlyer(arrival);
    document.body.appendChild(flyer);
    const scale = target.width / arrival.size;
    const flight = flyer.animate(
      [
        { transform: "translate(0, 0) scale(1)" },
        {
          transform: `translate(${target.left - arrival.x}px, ${target.top - arrival.y}px) scale(${scale})`,
        },
      ],
      { duration: FLIGHT_MS, easing: EASE_SOFT, fill: "forwards" },
    );
    let nameIn: Animation | null = null;
    flight.onfinish = () => {
      arrivalRef.current = null;
      flyer.remove();
      avatar.style.opacity = "";
      if (!name) return;
      name.style.opacity = "";
      nameIn = name.animate(
        [
          { opacity: 0, transform: "translateX(-6px)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: NAME_IN_MS, easing: EASE_SOFT },
      );
    };
    return () => {
      // Размонтирование посреди полёта (свернули меню, ушли со страницы): всё на место.
      flight.onfinish = null;
      flight.cancel();
      nameIn?.cancel();
      flyer.remove();
      avatar.style.opacity = "";
      if (name) name.style.opacity = "";
    };
  }, [avatarRef, nameRef]);
}

/** Круг аватара экрана приветствия: фото или инициалы (как `.flyer` макета). */
function createFlyer(arrival: WorkstationArrival): HTMLDivElement {
  const flyer = document.createElement("div");
  flyer.setAttribute("aria-hidden", "true");
  Object.assign(flyer.style, {
    position: "fixed",
    left: `${arrival.x}px`,
    top: `${arrival.y}px`,
    width: `${arrival.size}px`,
    height: `${arrival.size}px`,
    borderRadius: "9999px",
    overflow: "hidden",
    zIndex: "45",
    pointerEvents: "none",
    transformOrigin: "0 0",
    willChange: "transform",
    display: "grid",
    placeItems: "center",
    background: "hsl(var(--brand) / 0.1)",
    color: "hsl(var(--brand-text))",
    fontSize: `${Math.round(arrival.size * 0.34)}px`,
    fontWeight: "650",
  } satisfies Partial<CSSStyleDeclaration>);
  if (arrival.avatarUrl) {
    const img = document.createElement("img");
    img.src = arrival.avatarUrl;
    img.alt = "";
    Object.assign(img.style, { width: "100%", height: "100%", objectFit: "cover" });
    // Фото не загрузилось — остаются инициалы под ним.
    img.onerror = () => {
      img.remove();
      flyer.textContent = arrival.initials;
    };
    flyer.appendChild(img);
  } else {
    flyer.textContent = arrival.initials;
  }
  return flyer;
}
