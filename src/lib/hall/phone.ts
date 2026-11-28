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

const LAYOUTS = ["3,3,2,2", "3,3,4", "3,7"];

/**
 * Номер из групп цифр, разделённых пробелами. Склейка допустима только когда 10 цифр абонента
 * лежат по реальной раскладке (3+3+2+2, 3+3+4, 3+7), иначе даты, времена и суммы
 * («12 03 2026 18 30») дали бы чужие ключи:
 *  (a) «7» / «8» / «+7», затем группа из 3 цифр на 3, 4, 8 или 9 (мобильный или городской код);
 *  (b) без префикса только мобильный: группа из 3 цифр на 9.
 * Отдельная группа, сама являющаяся номером, принимается как есть (solidKey).
 */
function fromGroups(token: string): string | null {
  const groups = token.trim().split(/\s+/);
  const collect = (from: number, prefixed: boolean): string | null => {
    let total = 0;
    for (let j = from; j < groups.length; j++) {
      total += digitsOf(groups[j]).length;
      if (total < 10) continue;
      if (total > 10) return null;
      const text = groups.slice(from, j + 1).join(" ").replace(/[()]/g, " ");
      const segs = text.split(/[\s\-]+/).filter(Boolean);
      if (!segs.every((x) => /^\d+$/.test(x))) return null;
      if (!LAYOUTS.includes(segs.map((x) => x.length).join(","))) return null;
      const first = segs[0][0];
      if (!(prefixed ? "3489" : "9").includes(first)) return null;
      return phoneKey(segs.join(""));
    }
    return null;
  };
  for (let i = 0; i < groups.length; i++) {
    const single = solidKey(groups[i]);
    if (single) return single;
    if ((groups[i] === "7" || groups[i] === "8" || groups[i] === "+7") && i + 1 < groups.length) {
      const key = collect(i + 1, true);
      if (key) return key;
    }
    const key = collect(i, false);
    if (key) return key;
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
