/**
 * «Отметить приход» на рабочей станции: тексты приветствия после ПИНа
 * (макет docs/superpowers/specs/assets/2026-12-01-station-polish.html, вкладка
 * «Отметка прихода») и время отметки. Чистый модуль — гоняется под `node --test`.
 */

export type CheckInGender = "male" | "female" | null;

export type CheckInResult = {
  status: "marked" | "already";
  /** Время отметки «HH:MM» по часам заведения. */
  time: string;
  /** Имя отметившегося; пустое — без имени. */
  name: string;
  gender: CheckInGender;
  /** Инициалы — если фото нет или оно не загрузилось. */
  initials: string;
  /** Фото для круга (копия через оптимизатор) или `null`. */
  avatarUrl: string | null;
  /** Смена, которой засчитана отметка (время по часам заведения); `null` — отметка без смены. */
  shift: { start: string; end: string; role: string | null } | null;
  /**
   * Опоздание в минутах по правилу зарплаты: floor((отметка − начало смены) / 1 мин),
   * 0 — вовремя; `null` — отметка без смены.
   */
  lateMinutes: number | null;
};

/**
 * Событие окна: на станции отметили приход. «Смена сейчас» по нему
 * перечитывает себя сразу, не дожидаясь минутного обновления.
 */
export const CHECK_IN_EVENT = "ws:checked-in";

/**
 * Фразы под «Привет, <имя>!»: вовремя — радостные, с опозданием — поддерживающие,
 * без упрёка. Общие — для всех, `male` / `female` — по полу в профиле (пол не
 * указан — только общие). Пополнять правкой этого файла.
 */
export const CHECK_IN_PHRASES: Record<"onTime" | "late", { common: string[]; male: string[]; female: string[] }> = {
  onTime: {
    common: [
      "Отличной смены — сегодня всё получится",
      "Минута в минуту — так держать",
      "Вовремя и с настроением — лучшее начало смены",
      "Пусть смена пролетит легко",
      "Хорошее начало — половина хорошей смены",
      "Гости будут рады тебя видеть",
    ],
    male: ["Ты вовремя — значит, всё под контролем", "Пришёл вовремя — уважаем", "Ты готов — зал тоже"],
    female: ["Ты вовремя — значит, всё под контролем", "Пришла вовремя — уважаем", "Ты готова — зал тоже"],
  },
  late: {
    common: [
      "Выдыхай — смена уже началась, всё успеем",
      "Главное, что ты здесь — поехали",
      "Спокойно, без спешки — всё наверстаем",
      "Ты на месте — теперь всё получится",
      "Рады, что ты с нами — хорошей смены",
      "Включаемся спокойно — вечер только начинается",
    ],
    male: ["Добрался — и это главное", "Ты пришёл — дальше всё по плану"],
    female: ["Добралась — и это главное", "Ты пришла — дальше всё по плану"],
  },
};

/** Опоздание — от одной полной минуты, как в зарплате и «Смене сейчас». */
export function isLate(r: Pick<CheckInResult, "lateMinutes">): boolean {
  return r.lateMinutes !== null && r.lateMinutes >= 1;
}

/**
 * Случайная фраза: общие + подходящие по полу из набора «вовремя» или «опоздание».
 * Подряд одна и та же не выпадает: `last` исключается, если в наборе есть другие.
 */
export function pickCheckInPhrase(
  gender: CheckInGender,
  late: boolean,
  last: string | null = null,
  random: () => number = Math.random,
): string {
  const set = CHECK_IN_PHRASES[late ? "late" : "onTime"];
  const pool = gender === "male" ? [...set.common, ...set.male] : gender === "female" ? [...set.common, ...set.female] : set.common;
  const choices = pool.length > 1 && last !== null ? pool.filter((p) => p !== last) : pool;
  const index = Math.min(choices.length - 1, Math.max(0, Math.floor(random() * choices.length)));
  return choices[index];
}

const byGender = (gender: CheckInGender, male: string, female: string, unknown: string) =>
  gender === "male" ? male : gender === "female" ? female : unknown;

export type CheckInChip = { text: string; tone: "success" | "warning" | "neutral" };

export type CheckInGreeting = {
  /** «Привет, Никита!». */
  hello: string;
  /** Фраза под приветствием; при повторном ПИНе — «Ты уже на смене с 17:22». */
  line: string;
  /** «Пришёл 17:22 · вовремя», «Пришла 13:16 · опоздание 16 мин». */
  arrival: CheckInChip;
  /** «Смена 17:30–03:00 · Мастер» или «Смены в графике нет». */
  shift: CheckInChip;
  late: boolean;
  /** Конфетти — только первая отметка вовремя. */
  celebrate: boolean;
};

/** Приветствие после ПИНа; `phrase` — из `pickCheckInPhrase` (для новой отметки). */
export function checkInGreeting(r: CheckInResult, phrase: string): CheckInGreeting {
  const late = isLate(r);
  const name = r.name.trim();
  const came = byGender(r.gender, "Пришёл", "Пришла", "Пришёл(а)");
  let arrival: CheckInChip;
  if (r.lateMinutes === null) arrival = { text: `${came} ${r.time}`, tone: "success" };
  else if (late) arrival = { text: `${came} ${r.time} · опоздание ${r.lateMinutes} мин`, tone: "warning" };
  else arrival = { text: `${came} ${r.time} · вовремя`, tone: "success" };
  const shift: CheckInChip = r.shift
    ? { text: [`Смена ${r.shift.start}–${r.shift.end}`, r.shift.role?.trim()].filter(Boolean).join(" · "), tone: "neutral" }
    : { text: "Смены в графике нет", tone: "neutral" };
  const line =
    r.status === "already"
      ? byGender(
          r.gender,
          `Ты уже отметился — на смене с ${r.time}`,
          `Ты уже отметилась — на смене с ${r.time}`,
          `Ты уже на смене с ${r.time}`,
        )
      : phrase;
  return {
    hello: name ? `Привет, ${name}!` : "Привет!",
    line,
    arrival,
    shift,
    late,
    celebrate: r.status === "marked" && !late,
  };
}

/** Время по часам заведения, «HH:MM». */
export function checkInClock(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: timezone,
  }).format(new Date(iso));
}
