/**
 * Варианты анкеты гостя — из базы гостей в Notion («CRM», CHILLING), выбор владельца
 * 30.11.2026. Руками вариантами заполняются только эти поля; привычки по чекам Quick
 * Resto и кальянные предпочтения из Telegram-бота придут из своих источников (только
 * чтение), «Премиум» — свойство табака, не гостя.
 */
export const GUEST_SOCIABILITY = ["Необщительный", "Неинициативный", "Общительный", "Гиперкоммуникативный"] as const;
export const GUEST_PERSONALITY = [
  "Спокойный", "Дружелюбный", "Вежливый", "Порядочный", "Пунктуальный", "Добрый", "Жизнерадостный",
  "Искренний", "Любознательный", "Эрудированный", "Остроумный", "Перфекционист", "Самоуверенный",
  "Скромный", "Застенчивый", "Агрессивный", "Грубый", "Наглый", "Раздражительный", "Хитрый", "Сноб",
] as const;
export const GUEST_HOBBIES = [
  "Футбол", "Теннис", "Баскетбол", "Охота", "Шахматы", "Программирование", "Нарды", "Рыбалка", "Волейбол",
  "Бильярд", "Рисование", "Велоспорт", "Лыжи", "Сноуборд", "Альпинизм", "Боевые искусства", "Походы", "Йога",
  "Спортивный зал", "Музыка", "Юмор", "Животные", "Бар-хоппинг", "Покер", "Автомобили", "Фотография",
  "Кулинария", "Рукоделие", "Бег", "Парашют", "Танцы", "Квесты", "Кино", "Путешествия", "Кальян", "Армреслинг",
] as const;
export const GUEST_MOBILITY = ["Без проблем", "Нормально", "Негативно", "Категорически запрещено"] as const;
export const GUEST_GENDER = ["Мужской", "Женский"] as const;
/** «Исключения из правил» (в Notion — «Лояльность»): меняет только владелец. */
export const GUEST_BENEFITS = [
  "Не пробивается сервисный сбор на еду",
  "Не пробивается сервисный сбор на напитки",
  "Не пробивается сервисный сбор на алкоголь",
  "Не действуют правила по количеству кальянов",
  "Нет ограничений на времяпровождение",
] as const;

export const MONTHS_GENITIVE = [
  "января", "февраля", "марта", "апреля", "мая", "июня",
  "июля", "августа", "сентября", "октября", "ноября", "декабря",
] as const;

/** Варианты списка плюс уже записанные значения не из него (старые данные не теряются). */
export function withCurrent(options: readonly string[], current: readonly string[] | string | null | undefined): string[] {
  const extra = (Array.isArray(current) ? current : current ? [current] : []).filter((v) => !options.includes(v));
  return [...options, ...extra];
}

/**
 * Телефон так, как его признаёт база (`crm_first_phone_key`, 431): только цифры, плюс,
 * пробелы, скобки и дефисы; 11 цифр на 7/8 или 10 цифр на 3, 4, 8, 9 (если цифры
 * разбиты пробелами без префикса — только мобильный на 9). Иначе (подпись, ИНН, дата)
 * — не телефон. Возвращает E.164 (+7XXXXXXXXXX) или null.
 */
export function toE164(raw: string): string | null {
  const t = raw.trim();
  if (!/^\+?[0-9][0-9 \t()-]*$/.test(t)) return null;
  const d = t.replace(/\D/g, "");
  if (d.length === 11 && (d[0] === "7" || d[0] === "8")) return `+7${d.slice(1)}`;
  if (d.length === 10 && "3489".includes(d[0])) {
    const grouped = /[ \t]/.test(t) && !/^(\+7|8|7)[ \t(-]/.test(t);
    return grouped && d[0] !== "9" ? null : `+7${d}`;
  }
  return null;
}

const EMAIL_ONLY = /^[^\s,;<>()@]+@[^\s,;<>()@]+\.[a-zа-яё]{2,}$/i;

/**
 * Свободный текст «Контактов» → телефоны (E.164), почта и «Прочее» — по строкам и
 * частям строки через запятую. Часть, которая целиком телефон или целиком почта, уходит
 * в свою строку; строка с подписью («Жена: +7 916…», «ИНН 7701234567») остаётся в
 * «Прочем» целиком, как написана. Регистр почты не меняется.
 */
export function splitContacts(text: string | null | undefined): { phones: string[]; emails: string[]; other: string } {
  const phones: string[] = [];
  const emails: string[] = [];
  const other: string[] = [];
  for (const line of (text ?? "").split(/\n/)) {
    const parts = line.split(/[,;]/).map((x) => x.trim()).filter(Boolean);
    if (parts.length === 0) continue;
    const rest: string[] = [];
    for (const part of parts) {
      const phone = toE164(part);
      if (phone) {
        if (!phones.includes(phone)) phones.push(phone);
      } else if (EMAIL_ONLY.test(part)) {
        if (!emails.some((e) => e.toLowerCase() === part.toLowerCase())) emails.push(part);
      } else rest.push(part);
    }
    if (rest.length) other.push(rest.join(", "));
  }
  return { phones, emails, other: other.join("\n") };
}

/** Телефоны, почта и «Прочее» обратно в текст «Контактов»; пусто — null. */
export function joinContacts(phones: readonly string[], emails: readonly string[], other: string): string | null {
  const lines = [
    ...phones.filter((p) => toE164(p) !== null),
    ...emails.map((e) => e.trim()).filter(Boolean),
    other.trim(),
  ].filter(Boolean);
  return lines.length ? lines.join("\n") : null;
}

/**
 * Имя и фамилия гостя в одном поле `name` (как «Имя / Фамилия» в Notion): имя — первое
 * слово, фамилия — остальное. Поиск и показ имени идут по `name` как раньше.
 */
export function splitName(name: string | null | undefined): { first: string; last: string } {
  const t = (name ?? "").trim().replace(/\s+/g, " ");
  const i = t.indexOf(" ");
  return i < 0 ? { first: t, last: "" } : { first: t.slice(0, i), last: t.slice(i + 1) };
}
export function joinName(first: string, last: string): string {
  return [first.trim(), last.trim()].filter(Boolean).join(" ");
}

/** Виды контакта: строки формы и «предпочтительный» (сердечко) — по виду, в поле `channels`. */
export const CONTACT_KINDS = ["phone", "telegram", "whatsapp", "instagram", "email"] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];
export const CONTACT_LABEL: Record<ContactKind, string> = {
  phone: "Телефон",
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  email: "Email",
};

/** Номер машины как его хранят резерв и гость: без пробелов, заглавными («а123вс 77» → «А123ВС77»), до 20 знаков. */
export const PLATE_MAX = 20;
export function normalizePlate(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, "").slice(0, PLATE_MAX);
}
/** Номера машин гостя: без пустых и повторов, не больше 20 (как проверяет база). */
export function normalizePlates(list: readonly string[]): string[] {
  return [...new Set(list.map(normalizePlate).filter(Boolean))].slice(0, 20);
}
