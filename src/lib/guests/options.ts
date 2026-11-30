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
export const GUEST_ALCOHOL = ["Крайне негативное", "Не употребляет", "Изредка выпивает", "Выпивает в компании", "Любит выпить"] as const;
export const GUEST_MOBILITY = ["Без проблем", "Нормально", "Негативно", "Категорически запрещено"] as const;
export const GUEST_CHANNELS = ["Телефон", "Telegram", "WhatsApp", "Instagram"] as const;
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

/** Номер телефона в тексте: «+7 916 111-22-33», «8(916)1112233», «89161112233». */
const PHONE = /(?<!\d)(?:\+7|8|7)?[ \t(-]*\d{3}[ \t)-]*\d{3}[ \t-]*\d{2}[ \t-]*\d{2}(?!\d)/g;

/** Телефон в E.164 (+7XXXXXXXXXX) или null, если это не российский номер из 10–11 цифр. */
export function toE164(raw: string): string | null {
  const d = raw.replace(/\D/g, "");
  if (d.length === 10) return `+7${d}`;
  if (d.length === 11 && (d[0] === "7" || d[0] === "8")) return `+7${d.slice(1)}`;
  return null;
}

/**
 * Свободный текст «Контактов» → телефоны (E.164) и остаток без них («Прочее»): форма
 * показывает телефоны полями с маской, а остальное не теряется.
 */
export function splitContacts(text: string | null | undefined): { phones: string[]; other: string } {
  const src = text ?? "";
  const phones: string[] = [];
  const other = src.replace(PHONE, (m) => {
    const p = toE164(m);
    if (!p) return m;
    if (!phones.includes(p)) phones.push(p);
    return " ";
  });
  return {
    phones,
    other: other
      .split(/\n/)
      .map((l) => l.replace(/^[\s,;]+|[\s,;]+$/g, "").replace(/\s{2,}/g, " ").replace(/\s+([,;])/g, "$1"))
      .filter(Boolean)
      .join("\n"),
  };
}

/** Телефоны и «Прочее» обратно в текст «Контактов»; пусто — null. */
export function joinContacts(phones: readonly string[], other: string): string | null {
  const lines = [...phones.filter((p) => toE164(p) !== null), other.trim()].filter(Boolean);
  return lines.length ? lines.join("\n") : null;
}
