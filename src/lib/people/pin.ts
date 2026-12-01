// ПИН кассы и рабочей станции: один на человека (сотрудник — user_venue_roles.terminal_pin,
// подменный — payroll_employees.quickresto_pin). Ровно 4 цифры, уникален в заведении
// (триггеры миграции 469). Чистые функции — без базы, их проверяет `node --test`.

/** ПИН, которым можно войти на станцию и отметить приход: ровно 4 цифры. */
export function isStationPin(pin: string | null | undefined): pin is string {
  return typeof pin === "string" && /^\d{4}$/.test(pin);
}

/**
 * Свободные ПИНы для выдачи: 1000–9999 (без ведущего нуля — так их выдаёт и принимает касса
 * Quick Resto), не из `taken`. Свободных нет — ошибка.
 */
export function freePins(taken: ReadonlySet<string>): string[] {
  const free: string[] = [];
  for (let i = 1000; i < 10000; i++) {
    const pin = String(i);
    if (!taken.has(pin)) free.push(pin);
  }
  if (!free.length) throw new Error("Свободных ПИНов не осталось");
  return free;
}

/**
 * Случайный свободный ПИН из `freePins`. `random` — число из [0, 1) (`Math.random` в тестах;
 * на сервере — `pickFreePinSecure`, он берёт индекс криптостойко).
 */
export function pickFreePin(taken: ReadonlySet<string>, random: () => number): string {
  const free = freePins(taken);
  const index = Math.min(free.length - 1, Math.max(0, Math.floor(random() * free.length)));
  return free[index];
}

export type PinEmployee = {
  id: string;
  name: string;
  casual: boolean;
  local_user_id: string | null;
  quickresto_pin: string | null;
};

/** Сотрудник заведения: учётная запись, ПИН и должность (`user_venue_roles`). */
export type PinStaffRow = { user_id: string; terminal_pin: string | null; role_id: string | null };

/**
 * ПИНы штатных сотрудников, которые выходят на смены: учётная запись → ПИН. Сотрудник
 * должности с выключенным «Выходит на смены» (`schedule_hidden_roles` заведения) приход не
 * отмечает — его в карте нет, и `peopleWithoutPin` его не считает. Но если ему всё же
 * ставят смены (`withShifts` — опубликованные смены в заведении в окне вокруг сегодня),
 * ПИН ему нужен, и он остаётся.
 */
export function checkInStaffPins(
  staff: readonly PinStaffRow[],
  hiddenRoleIds: ReadonlySet<string>,
  withShifts: ReadonlySet<string>,
): Map<string, string | null> {
  return new Map(
    staff
      .filter((r) => !(r.role_id && hiddenRoleIds.has(r.role_id)) || withShifts.has(r.user_id))
      .map((r) => [r.user_id, r.terminal_pin]),
  );
}

/** Окно смен для `checkInStaffPins`: столько дней назад и вперёд от сегодня. */
export const PIN_SHIFT_WINDOW_DAYS = 14;

/**
 * Кому нужно выдать ПИН для рабочей станции: действующие сотрудники зарплаты, которые
 * отмечают приход (`marks`), без ПИНа из 4 цифр. Штатный — по ПИНу в заведении
 * (`staffPins`: учётная запись → ПИН у тех, кто сейчас работает в заведении; кого там нет —
 * не считается), подменный — по ПИНу, выданному для Quick Resto. Имена — по алфавиту.
 */
export function peopleWithoutPin(input: {
  employees: readonly PinEmployee[];
  staffPins: ReadonlyMap<string, string | null>;
  marks: (employeeId: string) => boolean;
}): string[] {
  const names: string[] = [];
  for (const e of input.employees) {
    if (!input.marks(e.id)) continue;
    if (e.casual) {
      if (!isStationPin(e.quickresto_pin)) names.push(e.name);
      continue;
    }
    if (!e.local_user_id || !input.staffPins.has(e.local_user_id)) continue;
    if (!isStationPin(input.staffPins.get(e.local_user_id))) names.push(e.name);
  }
  return names.sort((a, b) => a.localeCompare(b, "ru"));
}

/**
 * Предупреждение после возврата уволенного: его старый ПИН за это время выдали другому, и база
 * (469) сбросила ПИН при возврате. `null` — ПИН на месте или его не было.
 */
export function restoredPinWarning(before: string | null | undefined, after: string | null | undefined): string | null {
  return before && !after
    ? "Сотрудник возвращён без ПИНа: его прежний ПИН уже у другого в заведении. Выдайте новый в карточке сотрудника"
    : null;
}
