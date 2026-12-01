/**
 * Строка главной «Сегодня на смене день рождения у Никиты» (спека
 * 2026-12-01-hall-events, п. 1). Видят те, кто планирует график
 * (`schedule.view_all`); кто именинник — решает база (`home_shift_birthdays`,
 * миграция 488), сюда приходят только имена. Чистый модуль — гоняется под `node --test`.
 */

export type BirthdayGender = "male" | "female" | null;

/** Мужские имена с беглой гласной или сменой ё: «у Павла», а не «у Павела». */
const FLEETING: Record<string, string> = { Павел: "Павла", Лев: "Льва", Пётр: "Петра", Петр: "Петра" };

/** После этих букв «-а» → «-и», а не «-ы» (Ольга → Ольги). */
const HUSHING = /[гкхжчшщ]$/;

/**
 * Имя в родительном падеже («у Никиты») или `null`, если уверенно не склоняется.
 * Склоняем только одно русское имя с заглавной буквы по окончанию и полу:
 * -а/-я — у всех (Никита → Никиты, Ольга → Ольги, Мария → Марии, Илья → Ильи);
 * мужские на согласную, -й и -ь (Иван → Ивана, Андрей → Андрея, Игорь → Игоря);
 * женские на -ь (Любовь → Любови); беглая гласная — по списку (Павел → Павла, Лев → Льва,
 * Пётр → Петра), остальные мужские на -ел/-ев/-ок/-ек/-ец — `null`. Женские на согласную
 * (Кейт), иностранные, двойные имена и имена без пола на согласную, -й и -ь — `null`.
 */
export function genitiveFirstName(name: string, gender: BirthdayGender): string | null {
  const n = name.trim();
  if (!/^[А-ЯЁ][а-яё]+$/.test(n)) return null;
  if (gender === "male" && FLEETING[n]) return FLEETING[n];
  const stem = n.slice(0, -1);
  const last = n.at(-1)!;
  if (last === "а") return stem + (HUSHING.test(stem) ? "и" : "ы");
  if (last === "я") return stem + "и";
  if (gender === "male") {
    if (last === "й" || last === "ь") return stem + "я";
    // Беглую гласную не угадываем: известные имена — в FLEETING, прочие такие — без склонения.
    if (/(ел|ев|ок|ек|ец)$/.test(n)) return null;
    if (/[бвгджзклмнпрстфхцчшщ]/.test(last)) return n + "а";
    return null;
  }
  if (gender === "female" && last === "ь") return stem + "и";
  return null;
}

/** «Никиты», «Никиты и Анны», «Никиты, Анны и Игоря». */
function joinRu(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} и ${items.at(-1)}`;
}

/**
 * Строка над списком «Смены сейчас»: «Сегодня на смене день рождения у Никиты».
 * Если хоть одно имя не склоняется — без склонения: «Сегодня на смене день
 * рождения: Кейт, Никита». Именинников нет — `null`.
 */
export function birthdayLine(people: { name: string; gender: BirthdayGender }[]): string | null {
  const named = people.map((p) => ({ ...p, name: p.name.trim() })).filter((p) => p.name);
  if (!named.length) return null;
  const genitives = named.map((p) => genitiveFirstName(p.name, p.gender));
  if (genitives.every((g): g is string => g !== null)) return `Сегодня на смене день рождения у ${joinRu(genitives)}`;
  return `Сегодня на смене день рождения: ${named.map((p) => p.name).join(", ")}`;
}
