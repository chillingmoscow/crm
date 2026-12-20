/**
 * Подсказки «А вы знали?» на рабочей станции (дизайн 2026-12-01-station-comfort, п. 3):
 * время от времени в углу станции всплывает карточка с приёмом, к которому ребята ещё
 * не привыкли. Правило показа:
 * - на станции (в этом браузере) — не чаще одной подсказки в час
 *   (`TIP_INTERVAL_MS`) и не раньше чем через несколько минут после открытия
 *   (`TIP_FIRST_DELAY_MS`);
 * - каждую подсказку вошедший видит не больше двух раз (`TIP_MAX_SHOWS`) —
 *   счётчик хранится на этом компьютере для этого человека;
 * - не во время ввода, не при открытом окне или меню и не при отметке прихода
 *   (`busy` — это решает экран);
 * - подсказка про «Резервы» — только в «Резервах», про главную — только на главной;
 * - подсказка про блок главной или действие по праву — только если блок включён для
 *   заведения и право у вошедшего есть (`needs` ⊂ `features`, см. `stationTipFeatures`).
 *
 * Набор пополняется правкой `STATION_TIPS`. Чистый модуль без React и Next;
 * `localStorage` трогает экран, здесь — только разбор и запись значений.
 */

export type TipPlace = "home" | "hall" | "any";

/** Что должно быть у станции, чтобы подсказка имела смысл: включённый блок главной или право. */
export type TipNeed = "block:tasks" | "block:payouts" | "perm:schedule.review" | "perm:payroll.hand_out";

export type StationTip = { id: string; text: string; place: TipPlace; needs?: readonly TipNeed[] };

/**
 * Возможности станции для подсказок: включённые блоки главной заведения и права
 * вошедшего (коды `list_my_permissions`).
 */
export function stationTipFeatures(enabledBlocks: readonly string[], permissions: readonly string[]): TipNeed[] {
  const out: TipNeed[] = [];
  if (enabledBlocks.includes("tasks")) out.push("block:tasks");
  if (enabledBlocks.includes("payouts")) out.push("block:payouts");
  if (permissions.includes("schedule.review")) out.push("perm:schedule.review");
  if (permissions.includes("payroll.hand_out")) out.push("perm:payroll.hand_out");
  return out;
}

export const STATION_TIPS: readonly StationTip[] = [
  {
    id: "pin-keyboard",
    place: "any",
    text: "Чтобы отметить приход, ничего нажимать не нужно — просто наберите свой ПИН на клавиатуре.",
  },
  {
    id: "table-menu",
    place: "hall",
    text: "Правая кнопка мыши по столу открывает все действия с ним — те же, что в меню «⋯».",
  },
  {
    id: "hall-views",
    place: "hall",
    text: "В «Резервах» три вида: «Столы», «Список» и «Таймлайн». Переключаются над залом.",
  },
  {
    id: "hall-layout",
    place: "hall",
    text: "Кнопка «Раскладка» в «Резервах» меняет вид карточек столов и сколько их в ряд.",
  },
  {
    id: "hall-hotkeys",
    place: "hall",
    text: "В «Резервах» есть горячие клавиши: N — новый резерв, ← и → — соседний день, T — сегодня. Цифры на станции — для ПИНа. Все клавиши — Shift + ?",
  },
  {
    id: "task-accept",
    place: "home",
    needs: ["block:tasks", "perm:schedule.review"],
    text: "Задачу можно принять прямо с главной: нажмите на неё в блоке «Задачи на сегодня».",
  },
  {
    id: "payout-hand-out",
    place: "home",
    needs: ["block:payouts", "perm:payroll.hand_out"],
    text: "Отдали зарплату на руки — нажмите «Выдал(а)» в блоке «Выплаты сегодня»: будет видно, кто и когда выдал.",
  },
  {
    id: "kb-comments",
    place: "any",
    text: "В базе знаний можно спросить про любой фрагмент: выделите текст и нажмите кнопку комментария.",
  },
];

/** Не чаще одной подсказки в час на станции. */
export const TIP_INTERVAL_MS = 60 * 60 * 1000;
/** Первая подсказка — не сразу после открытия станции. */
export const TIP_FIRST_DELAY_MS = 5 * 60 * 1000;
/** Сколько раз один человек видит одну подсказку. */
export const TIP_MAX_SHOWS = 2;
/** «Печатает» — последняя клавиша была недавно. */
export const TIP_TYPING_PAUSE_MS = 15_000;

/** Когда станция в этом браузере последний раз показала подсказку (мс), общий для всех вошедших. */
export const TIP_LAST_KEY = "ws_tips_last";
/** Счётчик показов подсказок человеку на этом компьютере. */
export function tipCountsKey(userId: string): string {
  return `ws_tips:${userId}`;
}
/** Только для разработки: короче интервал и первая пауза, мс (на проде не читается). */
export const TIP_DEV_INTERVAL_KEY = "ws_tips_dev_interval_ms";

/** Где сейчас станция: главная, «Резервы» или другой раздел. */
export function tipPlaceOf(pathname: string): "home" | "hall" | "other" {
  if (pathname === "/station" || pathname.startsWith("/station/")) return "home";
  if (pathname === "/crm/hall" || pathname.startsWith("/crm/hall/")) return "hall";
  return "other";
}

export type TipCounts = Record<string, number>;

export function parseTipCounts(raw: string | null): TipCounts {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: TipCounts = {};
    for (const [k, n] of Object.entries(v as Record<string, unknown>))
      if (typeof n === "number" && Number.isFinite(n) && n > 0) out[k] = Math.floor(n);
    return out;
  } catch {
    return {};
  }
}

export function parseTipLast(raw: string | null): number | null {
  const n = raw === null ? NaN : Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export type PickTipInput = {
  now: number;
  /** Когда открыта станция в этой вкладке. */
  startedAt: number;
  /** Последний показ на станции; null — не было. */
  lastShownAt: number | null;
  counts: TipCounts;
  place: "home" | "hall" | "other";
  /** Ввод, открытое окно или меню, отметка прихода, скрытая вкладка. */
  busy: boolean;
  /** Включённые блоки и права станции; подсказка с `needs` вне этого набора не показывается. */
  features: readonly TipNeed[];
  intervalMs?: number;
  firstDelayMs?: number;
  tips?: readonly StationTip[];
};

/**
 * Какую подсказку показать сейчас; null — не время. Из подходящих к месту и ещё не
 * показанных дважды — та, что показывалась реже, при равенстве — по порядку списка.
 */
export function pickTip({
  now,
  startedAt,
  lastShownAt,
  counts,
  place,
  busy,
  features,
  intervalMs = TIP_INTERVAL_MS,
  firstDelayMs = TIP_FIRST_DELAY_MS,
  tips = STATION_TIPS,
}: PickTipInput): StationTip | null {
  if (busy) return null;
  if (now - startedAt < firstDelayMs) return null;
  // Часы ушли назад (lastShownAt в будущем) — тоже ждём интервал, а не показываем сразу.
  if (lastShownAt !== null && Math.abs(now - lastShownAt) < intervalMs) return null;
  let best: StationTip | null = null;
  let bestCount = Infinity;
  for (const tip of tips) {
    if (tip.place !== "any" && tip.place !== place) continue;
    if (tip.needs?.some((n) => !features.includes(n))) continue;
    const n = counts[tip.id] ?? 0;
    if (n >= TIP_MAX_SHOWS) continue;
    if (n < bestCount) {
      best = tip;
      bestCount = n;
    }
  }
  return best;
}

/** Счётчики после показа подсказки. */
export function countTipShown(counts: TipCounts, id: string): TipCounts {
  return { ...counts, [id]: (counts[id] ?? 0) + 1 };
}
