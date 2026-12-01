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
  /**
   * Смена, которой засчитана отметка (время по часам заведения; `ended` — смена уже
   * закончилась); `null` — отметка без смены.
   */
  shift: { start: string; end: string; role: string | null; ended: boolean } | null;
  /**
   * Опоздание в минутах по правилу зарплаты (src/lib/payroll/discipline.ts):
   * round((отметка − начало смены) / 1 мин), не меньше 0; `null` — отметка без смены.
   */
  lateMinutes: number | null;
  /**
   * Праздник: сегодня (рабочая дата заведения) день рождения и это первое поздравление за
   * день (база решает одна на оба пути — вход своим ПИНом и «Отметить приход»). Повтор —
   * `false` и обычное приветствие. Сама дата не приходит.
   */
  birthday: boolean;
};

/**
 * Событие окна: на станции отметили приход. «Смена сейчас» по нему
 * перечитывает себя сразу, не дожидаясь минутного обновления.
 */
export const CHECK_IN_EVENT = "ws:checked-in";

/**
 * Фразы под «Привет, <имя>!»: вовремя — радостные, с опозданием — поддерживающие,
 * без упрёка, без смены в графике — спокойные (ни «вовремя», ни «опоздал»). Общие —
 * для всех, `male` / `female` — по полу в профиле (пол не указан — только общие).
 * Пополнять правкой этого файла.
 */
export type CheckInPhraseSet = "onTime" | "late" | "noShift";

export const CHECK_IN_PHRASES: Record<CheckInPhraseSet, { common: string[]; male: string[]; female: string[] }> = {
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
  noShift: {
    common: ["Отметка есть — хорошей работы", "Рады тебя видеть", "Хорошего дня в заведении"],
    male: [],
    female: [],
  },
};

/** Опоздание — больше нуля минут после округления, как в зарплате и «Смене сейчас». */
export function isLate(r: Pick<CheckInResult, "lateMinutes">): boolean {
  return r.lateMinutes !== null && r.lateMinutes > 0;
}

/** Какой набор фраз: без смены — спокойный, иначе по опозданию. */
export function phraseSet(r: Pick<CheckInResult, "shift" | "lateMinutes">): CheckInPhraseSet {
  return r.shift === null ? "noShift" : isLate(r) ? "late" : "onTime";
}

/**
 * Случайная фраза: общие + подходящие по полу из набора (`phraseSet`).
 * Подряд одна и та же не выпадает: `last` исключается, если в наборе есть другие.
 */
export function pickCheckInPhrase(
  gender: CheckInGender,
  kind: CheckInPhraseSet,
  last: string | null = null,
  random: () => number = Math.random,
): string {
  const set = CHECK_IN_PHRASES[kind];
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
  /** «Смена 17:30–03:00 · Мастер», «Смена 12:00–18:00 · закончилась» или «Смены в графике нет — …». */
  shift: CheckInChip;
  /** Цвет кольца и вспышки: вовремя — зелёный, опоздание — янтарный, без смены — нейтральный. */
  tone: "success" | "warning" | "neutral";
  /** Конфетти — первая отметка вовремя на смену или в день рождения. */
  celebrate: boolean;
  /** День рождения: «С днём рождения, <имя>!» и конфетти на весь экран при первой отметке. */
  birthday: boolean;
};

/** Приветствие после ПИНа; `phrase` — из `pickCheckInPhrase` (для новой отметки). */
export function checkInGreeting(r: CheckInResult, phrase: string): CheckInGreeting {
  const late = isLate(r);
  const name = r.name.trim();
  const came = byGender(r.gender, "Пришёл", "Пришла", "Пришёл(а)");
  let arrival: CheckInChip;
  if (r.lateMinutes === null || r.shift === null) arrival = { text: `${came} ${r.time}`, tone: "neutral" };
  else if (late) arrival = { text: `${came} ${r.time} · опоздание ${r.lateMinutes} мин`, tone: "warning" };
  else arrival = { text: `${came} ${r.time} · вовремя`, tone: "success" };
  const shift: CheckInChip = r.shift
    ? {
        text: [`Смена ${r.shift.start}–${r.shift.end}`, r.shift.ended ? "закончилась" : r.shift.role?.trim()]
          .filter(Boolean)
          .join(" · "),
        tone: "neutral",
      }
    : { text: "Смены в графике нет — управляющий разберётся", tone: "neutral" };
  let line = phrase;
  if (r.status === "already") {
    // «На смене» — только пока отмеченная смена идёт; иначе — просто когда отметился сегодня.
    line =
      r.shift && !r.shift.ended
        ? byGender(
            r.gender,
            `Ты уже отметился — на смене с ${r.time}`,
            `Ты уже отметилась — на смене с ${r.time}`,
            `Ты уже на смене с ${r.time}`,
          )
        : byGender(
            r.gender,
            `Ты уже отметился сегодня в ${r.time}`,
            `Ты уже отметилась сегодня в ${r.time}`,
            `Ты уже отметился(ась) сегодня в ${r.time}`,
          );
  }
  const tone = r.shift === null ? "neutral" : late ? "warning" : "success";
  const hello = r.birthday
    ? name
      ? `С днём рождения, ${name}!`
      : "С днём рождения!"
    : name
      ? `Привет, ${name}!`
      : "Привет!";
  return {
    hello,
    line,
    arrival,
    shift,
    tone,
    // В день рождения праздник и с опозданием, и без смены; повторный ПИН — без конфетти.
    celebrate: r.status === "marked" && (tone === "success" || r.birthday),
    birthday: r.birthday,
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
