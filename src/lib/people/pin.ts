// ПИН кассы и рабочей станции: один на человека (сотрудник — user_venue_roles.terminal_pin,
// подменный — payroll_employees.quickresto_pin). Ровно 4 цифры, уникален в заведении
// (триггеры миграции 467). Чистые функции — без базы, их проверяет `node --test`.

/** ПИН, которым можно войти на станцию и отметить приход: ровно 4 цифры. */
export function isStationPin(pin: string | null | undefined): pin is string {
  return typeof pin === "string" && /^\d{4}$/.test(pin);
}

/**
 * Случайный свободный ПИН: 4 цифры, не из `taken` и не «0000». `random` — число из [0, 1)
 * (`Math.random` или криптостойкий источник). Свободных нет — ошибка.
 */
export function pickFreePin(taken: ReadonlySet<string>, random: () => number): string {
  const free: string[] = [];
  for (let i = 1; i < 10000; i++) {
    const pin = String(i).padStart(4, "0");
    if (!taken.has(pin)) free.push(pin);
  }
  if (!free.length) throw new Error("Свободных ПИНов не осталось");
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
