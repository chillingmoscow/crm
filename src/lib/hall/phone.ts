/** Ключ телефона для поиска гостя: последние 10 цифр; иначе null (ник, обрывок номера). */
export function phoneKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 10) return null;
  return digits.slice(-10);
}
