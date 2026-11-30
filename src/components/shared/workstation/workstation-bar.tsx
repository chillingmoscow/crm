"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { personInitials } from "@/lib/format/initials";
import { avatarImageUrl } from "@/lib/people/avatar-thumb";
import { takeArrival, type WorkstationArrival } from "@/lib/workstation/arrival";
import { WORKSTATION_BAR_HEIGHT } from "./bar-height";
import { useEndWork } from "./use-end-work";
import { useWorkstationHeartbeat } from "./use-workstation-heartbeat";

type Props = {
  stationName: string;
  venueName: string;
  userName: string;
  /** `profiles.avatar_url` вошедшего; `null` — инициалы. */
  avatarUrl: string | null;
};

/** Аватар в полосе, px (макет `.mini`). */
const MINI_SIZE = 26;
/** Полёт аватара с экрана приветствия в полосу (макет `toHall()`). */
const FLIGHT_MS = 700;
/** Проявление «Работает: <имя>» после посадки. */
const NAME_IN_MS = 400;
const EASE_SOFT = "cubic-bezier(0.32, 0.72, 0, 1)";

/**
 * Полоса рабочей станции над приложением: где мы и кто вошёл.
 *
 * Экран на станции не блокируется, поэтому имя вошедшего с аватаром —
 * то, что не даёт следующему за стойкой работать под чужим именем (дизайн
 * станции, §2–3). Отсюда fixed на всю ширину, как у полосы режима просмотра:
 * не уезжает при прокрутке. Слой z-40 — над содержимым и липкой шапкой
 * (z-30), но под затемнением и окнами Dialog/Sheet (z-50). Здесь же сигнал
 * присутствия станции.
 *
 * Сразу после входа по ПИНу аватар прилетает сюда с экрана приветствия
 * (`takeArrival`, FLIP через Web Animations), затем проявляется имя.
 */
export function WorkstationBar({ stationName, venueName, userName, avatarUrl }: Props) {
  useWorkstationHeartbeat();
  const { pending, end } = useEndWork();
  const miniRef = useRef<HTMLSpanElement>(null);
  const nameRef = useRef<HTMLSpanElement>(null);
  useArrivalFlight(miniRef, nameRef);

  // Заведение — здесь: переключателя заведений на станции нет (дизайн §2).
  const caption = ["Рабочая станция", stationName, venueName].filter(Boolean).join(" · ");
  const name = userName || "сотрудник";

  return (
    <div
      className="fixed inset-x-0 top-0 z-40 flex items-center gap-3 border-b border-brand/15 bg-background bg-[linear-gradient(hsl(var(--brand)/0.06),hsl(var(--brand)/0.06))] px-4 md:px-6"
      style={{ height: WORKSTATION_BAR_HEIGHT }}
    >
      {/* Не хватает места — обрезается подпись, а «Работает: <имя>» видно
          целиком; на телефоне подписи нет, и обрезается уже имя. */}
      <span className="hidden min-w-0 truncate text-[13px] text-muted-foreground sm:block">
        {caption}
      </span>
      <span ref={miniRef} className="shrink-0">
        <MiniAvatar name={name} avatarUrl={avatarUrl} />
      </span>
      <span ref={nameRef} className="min-w-0 truncate text-[15px] font-semibold sm:shrink-0">
        Работает: {name}
      </span>
      <Button variant="outline" size="sm" disabled={pending} onClick={end} className="ml-auto shrink-0 bg-background">
        <LogOut />
        <span className="max-sm:sr-only">Завершить работу</span>
      </Button>
    </div>
  );
}

function MiniAvatar({ name, avatarUrl }: { name: string; avatarUrl: string | null }) {
  const [failed, setFailed] = useState(false);
  if (avatarUrl && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- адрес уже через оптимизатор (avatarImageUrl)
      <img
        src={avatarImageUrl(avatarUrl, 64)}
        alt=""
        width={MINI_SIZE}
        height={MINI_SIZE}
        onError={() => setFailed(true)}
        className="block rounded-full object-cover"
        style={{ width: MINI_SIZE, height: MINI_SIZE }}
      />
    );
  }
  return (
    <span
      aria-hidden
      className="grid place-items-center rounded-full bg-brand/10 text-[11px] font-semibold text-brand"
      style={{ width: MINI_SIZE, height: MINI_SIZE }}
    >
      {personInitials(name)}
    </span>
  );
}

/**
 * «Прилёт» аватара: флаг с экрана приветствия читается один раз при
 * монтировании. Копия круга 112 px встаёт туда, где он был на экране
 * приветствия, и уезжает в место аватара полосы (transform — без перекладки
 * вёрстки); после посадки аватар полосы появляется, имя проявляется сдвигом.
 * Без флага или при `prefers-reduced-motion` полоса просто стоит на месте.
 */
function useArrivalFlight(
  miniRef: React.RefObject<HTMLSpanElement | null>,
  nameRef: React.RefObject<HTMLSpanElement | null>,
) {
  // Флаг читается (и стирается) один раз на экземпляр: в StrictMode эффект
  // запускается дважды, и второй запуск иначе нашёл бы флаг уже стёртым.
  const arrivalRef = useRef<WorkstationArrival | null | undefined>(undefined);
  useLayoutEffect(() => {
    if (arrivalRef.current === undefined) arrivalRef.current = takeArrival();
    const arrival = arrivalRef.current;
    const mini = miniRef.current;
    const name = nameRef.current;
    if (!arrival || !mini || !name) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const target = mini.getBoundingClientRect();
    if (!target.width) return;

    mini.style.opacity = "0";
    name.style.opacity = "0";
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
    const land = () => {
      arrivalRef.current = null;
      flyer.remove();
      mini.style.opacity = "";
      name.style.opacity = "";
      nameIn = name.animate(
        [
          { opacity: 0, transform: "translateX(-6px)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: NAME_IN_MS, easing: EASE_SOFT },
      );
    };
    flight.onfinish = land;
    return () => {
      // Размонтирование посреди полёта (ушли со страницы): всё на место.
      flight.onfinish = null;
      flight.cancel();
      nameIn?.cancel();
      flyer.remove();
      mini.style.opacity = "";
      name.style.opacity = "";
    };
  }, [miniRef, nameRef]);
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
