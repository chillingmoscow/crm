import { normalizePhone } from "../format/phone.ts";

/** Ключ телефона для поиска гостя: 10 цифр абонента RU-номера; иначе null (ник, чужой или составной номер). */
export function phoneKey(raw: string | null | undefined): string | null {
  return normalizePhone(raw)?.slice(2) ?? null;
}

const digitCount = (g: string) => g.replace(/\D/g, "").length;

/** Склейки соседних групп цифр, разделённых пробелами (целый «забег» цифр не режем). */
function fromGroups(token: string): string | null {
  const groups = token.trim().split(/\s+/);
  // сначала полные 11 цифр (8/7 + номер), потом 10: «стол 5 8 916…» не должен дать «5 8 916 482 42»
  for (const want of [11, 10]) {
    for (let i = 0; i < groups.length; i++) {
      let total = 0;
      for (let j = i; j < groups.length; j++) {
        total += digitCount(groups[j]);
        if (total > want) break;
        if (total === want) {
          const key = phoneKey(groups.slice(i, j + 1).join(" "));
          if (key) return key;
        }
      }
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
    const key = phoneKey(m[0]) ?? fromGroups(m[0]);
    if (key) return key;
  }
  return null;
}
