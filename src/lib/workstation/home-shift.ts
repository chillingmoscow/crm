/**
 * Блок «Смена сейчас» главной станции: кто сегодня работает и пришёл ли.
 * Отметка прихода — из табеля (`payroll_attendance`) и сразу из отметок
 * «Отметить приход» на станции, как в «Смене сейчас» главной приложения.
 * Чистый модуль без React и Next.
 */
import { countRu } from "../format/plural.ts";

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
  /**
   * Сегодня (рабочая дата станции) день рождения — признак из базы (488), даты нет.
   * Необязателен на время выкатки: страница новой сборки против базы до 488 (или наоборот)
   * просто не покажет торт.
   */
  birthday?: boolean;
};

export type ShiftStatus =
  | { kind: "arrived"; at: string }
  | { kind: "late"; at: string; minutes: number }
  | { kind: "absent" }
  | { kind: "upcoming"; startsAt: string };

const MINUTE = 60_000;

/**
 * Опоздание в минутах — по правилу зарплаты (`lateness` в src/lib/payroll/discipline.ts,
 * загрузка дня в 470): минуты прихода после начала смены, округлённые до целых
 * (Math.round: 0:29 — вовремя, 0:30 и 0:40 — 1 мин); опоздание — больше нуля.
 */
export function lateMinutes(startsAt: string, arrivedAt: string): number {
  return Math.max(0, Math.round((Date.parse(arrivedAt) - Date.parse(startsAt)) / MINUTE));
}

/**
 * Статус прихода. Опоздание — `lateMinutes` > 0 (решение плана: отдельной настройки
 * допуска нет). Без отметки до начала смены — «Смена в …», после — «Не отметился».
 */
export function shiftStatus(p: { startsAt: string; arrivedAt: string | null }, now: Date): ShiftStatus {
  const start = Date.parse(p.startsAt);
  if (p.arrivedAt) {
    const minutes = lateMinutes(p.startsAt, p.arrivedAt);
    return minutes > 0 ? { kind: "late", at: p.arrivedAt, minutes } : { kind: "arrived", at: p.arrivedAt };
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
  /** Значок торта у имени. */
  birthday: boolean;
  /** «Сегодня первая смена». Нет в снимках, сохранённых прежней сборкой. */
  firstShift?: boolean;
};

const genderOf = (value: string | null): ShiftGender => (value === "male" || value === "female" ? value : null);

/** Строки блока в порядке из базы (по началу смены и имени). */
export function shiftRows(
  raw: StationShiftRaw[],
  now: Date,
  timezone: string,
  firstShifts: readonly string[] = [],
): ShiftRow[] {
  return raw.map((p) => ({
    key: p.shiftId,
    name: p.name?.trim() || "Сотрудник",
    avatarUrl: p.avatarUrl,
    sub: [p.role, `${clock(p.startsAt, timezone)}–${clock(p.endsAt, timezone)}`].filter(Boolean).join(" · "),
    status: shiftStatusLabel(shiftStatus(p, now), genderOf(p.gender), timezone),
    birthday: p.birthday === true,
    firstShift: firstShifts.includes(p.shiftId),
  }));
}

/**
 * Плитка «На смене» над колонками: сколько пришло из тех, кто сегодня работает
 * (опоздавшие тоже пришли), сколько из пришедших опоздали и сколько не отметились,
 * хотя смена уже началась. Те, чья смена ещё впереди, — только в «из Y».
 * Статусы — те же, что в строках «Смены сейчас» (`shiftStatus`).
 */
export type ShiftSummary = { arrived: number; total: number; late: number; absent: number };

export function shiftSummary(raw: Pick<StationShiftRaw, "startsAt" | "arrivedAt">[], now: Date): ShiftSummary {
  const out: ShiftSummary = { arrived: 0, total: raw.length, late: 0, absent: 0 };
  for (const p of raw) {
    const status = shiftStatus(p, now);
    if (status.kind === "arrived" || status.kind === "late") out.arrived += 1;
    if (status.kind === "late") out.late += 1;
    if (status.kind === "absent") out.absent += 1;
  }
  return out;
}

/** Кусок подписи плитки; `warning` — янтарным (опоздавшие). */
export type ShiftSummaryPart = { text: string; warning: boolean };

/**
 * Подпись плитки: «2 опоздали · 1 ещё не пришёл»; все пришли вовремя — «Все вовремя»;
 * пока ни у кого смена не началась — «Смены ещё не начались»; никто не работает — [].
 */
export function shiftSummaryParts(s: ShiftSummary): ShiftSummaryPart[] {
  if (s.total === 0) return [];
  const parts: ShiftSummaryPart[] = [];
  if (s.late > 0) parts.push({ text: countRu(s.late, "опоздал", "опоздали", "опоздали"), warning: true });
  if (s.absent > 0) parts.push({ text: countRu(s.absent, "ещё не пришёл", "ещё не пришли", "ещё не пришли"), warning: false });
  if (parts.length) return parts;
  return [{ text: s.arrived === 0 ? "Смены ещё не начались" : "Все вовремя", warning: false }];
}
