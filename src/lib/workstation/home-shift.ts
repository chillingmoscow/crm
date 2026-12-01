/**
 * Блок «Смена сейчас» главной станции: кто сегодня работает и пришёл ли.
 * Отметка прихода — из табеля (`payroll_attendance`) и сразу из отметок
 * «Отметить приход» на станции, как в «Смене сейчас» главной приложения.
 * Чистый модуль без React и Next.
 */

/** Строка из `station_home_shift()`. */
export type StationShiftRaw = {
  shiftId: string;
  userId: string | null;
  casualId: string | null;
  name: string | null;
  avatarUrl: string | null;
  role: string | null;
  gender: string | null;
  startsAt: string;
  endsAt: string;
  arrivedAt: string | null;
};

export type ShiftStatus =
  | { kind: "arrived"; at: string }
  | { kind: "late"; at: string; minutes: number }
  | { kind: "absent" }
  | { kind: "upcoming"; startsAt: string };

const MINUTE = 60_000;

/**
 * Опоздание — от одной полной минуты (решение плана: отдельной настройки
 * допуска нет). Без отметки до начала смены — «Смена в …», после — «Не отметился».
 */
export function shiftStatus(p: { startsAt: string; arrivedAt: string | null }, now: Date): ShiftStatus {
  const start = Date.parse(p.startsAt);
  if (p.arrivedAt) {
    const minutes = Math.floor((Date.parse(p.arrivedAt) - start) / MINUTE);
    return minutes >= 1 ? { kind: "late", at: p.arrivedAt, minutes } : { kind: "arrived", at: p.arrivedAt };
  }
  return now.getTime() >= start ? { kind: "absent" } : { kind: "upcoming", startsAt: p.startsAt };
}

export type ShiftGender = "male" | "female" | null;

/** Тоны — из палитры бейджей (`StatusBadge`). */
export type ShiftStatusLabel = { text: string; tone: "success" | "warning" | "danger" | "neutral" };

function clock(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone }).format(
    new Date(iso),
  );
}

/** Мужской / женский / неизвестный род. */
const byGender = (gender: ShiftGender, male: string, female: string, unknown: string) =>
  gender === "male" ? male : gender === "female" ? female : unknown;

export function shiftStatusLabel(status: ShiftStatus, gender: ShiftGender, timezone: string): ShiftStatusLabel {
  switch (status.kind) {
    case "arrived":
      return { text: `${byGender(gender, "Пришёл", "Пришла", "Пришёл(а)")} ${clock(status.at, timezone)}`, tone: "success" };
    case "late":
      return {
        text: `${byGender(gender, "Опоздал", "Опоздала", "Опоздал(а)")} на ${status.minutes} мин`,
        tone: "warning",
      };
    case "absent":
      return { text: byGender(gender, "Не отметился", "Не отметилась", "Не отметился(ась)"), tone: "danger" };
    case "upcoming":
      return { text: `Смена в ${clock(status.startsAt, timezone)}`, tone: "neutral" };
  }
}

export type ShiftRow = {
  key: string;
  name: string;
  avatarUrl: string | null;
  /** «Бармен · 16:00–02:00». */
  sub: string;
  status: ShiftStatusLabel;
};

const genderOf = (value: string | null): ShiftGender => (value === "male" || value === "female" ? value : null);

/** Строки блока в порядке из базы (по началу смены и имени). */
export function shiftRows(raw: StationShiftRaw[], now: Date, timezone: string): ShiftRow[] {
  return raw.map((p) => ({
    key: p.shiftId,
    name: p.name?.trim() || "Сотрудник",
    avatarUrl: p.avatarUrl,
    sub: [p.role, `${clock(p.startsAt, timezone)}–${clock(p.endsAt, timezone)}`].filter(Boolean).join(" · "),
    status: shiftStatusLabel(shiftStatus(p, now), genderOf(p.gender), timezone),
  }));
}
