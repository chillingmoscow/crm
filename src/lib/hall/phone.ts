import { normalizePhone } from "../format/phone.ts";

/** Ключ телефона для поиска гостя: 10 цифр абонента RU-номера; иначе null (ник, чужой или составной номер). */
export function phoneKey(raw: string | null | undefined): string | null {
  return normalizePhone(raw)?.slice(2) ?? null;
}

/**
 * Первый валидный номер из свободного текста (поле контактов может хранить
 * несколько номеров и слова): токены слева направо, первый, что нормализуется.
 */
export function firstPhoneKey(text: string | null | undefined): string | null {
  if (!text) return null;
  for (const m of text.matchAll(/\+?\d[\d\s()\-]*/g)) {
    const key = phoneKey(m[0]);
    if (key) return key;
  }
  return null;
}
