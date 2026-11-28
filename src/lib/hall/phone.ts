import { normalizePhone } from "../format/phone.ts";

/** Ключ телефона для поиска гостя: 10 цифр абонента RU-номера; иначе null (ник, чужой или составной номер). */
export function phoneKey(raw: string | null | undefined): string | null {
  return normalizePhone(raw)?.slice(2) ?? null;
}

const digitCount = (g: string) => g.replace(/\D/g, "").length;

/** В свободном тексте 10-значная группа без префикса — номер, только если начинается на код РФ (3, 4, 8, 9). */
function solidKey(group: string): string | null {
  const key = phoneKey(group);
  if (!key) return null;
  const d = group.replace(/\D/g, "");
  return d.length === 10 && !"3489".includes(d[0]) ? null : key;
}

const digitsOf = (g: string) => g.replace(/\D/g, "");

/**
 * Номер из групп цифр, разделённых пробелами. Склейка допустима только в двух формах,
 * иначе даты, времена и суммы («12 03 2026 18 30») дали бы чужие ключи:
 *  (a) «8» / «7» / «+7», затем группа из 3 цифр на 3, 4, 8 или 9 и ещё группы, всего 10 цифр после префикса;
 *  (b) группа из 3 цифр на 3, 4, 8 или 9 и ещё группы, всего ровно 10 цифр.
 * Отдельная группа, которая сама является номером («89164824218»), принимается как есть.
 */
function fromGroups(token: string): string | null {
  const groups = token.trim().split(/\s+/);
  const collect = (from: number): string | null => {
    let total = 0;
    for (let j = from; j < groups.length; j++) {
      total += digitsOf(groups[j]).length;
      if (total === 10) return phoneKey(groups.slice(from, j + 1).join(""));
      if (total > 10) return null;
    }
    return null;
  };
  for (let i = 0; i < groups.length; i++) {
    const single = solidKey(groups[i]);
    if (single) return single;
    const d = digitsOf(groups[i]);
    if ((groups[i] === "7" || groups[i] === "8" || groups[i] === "+7")
      && i + 1 < groups.length) {
      const next = digitsOf(groups[i + 1]);
      if (next.length === 3 && "3489".includes(next[0])) {
        const key = collect(i + 1);
        if (key) return key;
      }
    }
    if (d.length === 3 && "3489".includes(d[0])) {
      const key = collect(i);
      if (key) return key;
    }
  }
  return null;
}

/**
 * Первый валидный номер из свободного текста (поле контактов может хранить
 * несколько номеров и слова): токены слева направо, первый, что нормализуется.
 */
export function firstPhoneKey(text: string | null | undefined): string | null {
  if (!text) return null;
  for (const m of text.matchAll(/\+?\d[\d\s()\-]*/g)) {
    const key = /\s/.test(m[0].trim()) ? fromGroups(m[0]) : solidKey(m[0]);
    if (key) return key;
  }
  return null;
}
