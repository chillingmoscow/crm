/**
 * «С вами Анна, Мария и ещё 3» под ближайшей сменой. Чистый модуль: его гоняет `node --test`.
 */
export type ShiftMate = {
  /** Один человек с двумя сменами в этот день — одна запись. */
  id: string;
  firstName: string;
  lastName: string | null;
  /** Та же должность, что у смены сотрудника: такие стоят первыми. */
  sameRole: boolean;
};

type Span = { startsAt: string; endsAt: string };

/**
 * Работают ли в одно время. Смены встык не считаются: ушедший в 18:00 с тем, кто
 * пришёл в 18:00, не работает, а запрос графика отдаёт и касание границ.
 */
export function shiftsOverlap(a: Span, b: Span): boolean {
  return Date.parse(a.startsAt) < Date.parse(b.endsAt) && Date.parse(b.startsAt) < Date.parse(a.endsAt);
}

/** Сколько имён называем; остальные — «и ещё N». */
const NAMED = 4;

export function shiftMatesText(mates: readonly ShiftMate[]): string | null {
  const unique = [...new Map(mates.map((m) => [m.id, m])).values()].sort(
    (a, b) => Number(b.sameRole) - Number(a.sameRole) || a.firstName.localeCompare(b.firstName, "ru"),
  );
  if (unique.length === 0) return null;
  const twins = new Set(
    unique.map((m) => m.firstName).filter((name, i, all) => all.indexOf(name) !== i),
  );
  const name = (m: ShiftMate) =>
    twins.has(m.firstName) && m.lastName ? `${m.firstName} ${m.lastName.charAt(0)}.` : m.firstName;
  // Одного «ещё 1» не пишем: проще назвать.
  const shown = unique.length <= NAMED + 1 ? unique : unique.slice(0, NAMED);
  const names = shown.map(name);
  const rest = unique.length - shown.length;
  if (rest > 0) return `С вами ${names.join(", ")} и ещё ${rest}`;
  if (names.length === 1) return `С вами ${names[0]}`;
  return `С вами ${names.slice(0, -1).join(", ")} и ${names.at(-1)}`;
}
