/**
 * Код подключения станции: ровно шесть цифр. Пробелы и дефисы вокруг и внутри
 * убираем (код читают с экрана и вводят как «482 915»). Чистая функция без
 * зависимостей от Next — её гоняют под `node --test`.
 */
export function normalizeActivationCode(input: string): string | null {
  const code = input.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(code) ? code : null;
}
