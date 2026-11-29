/**
 * Логика выпадающего списка с вводом (`TimeCombobox`): какой вариант
 * подсветить и что сделать по Enter. Без React — проверяется тестами.
 */

export type ComboOption<T> = { value: T; label: string };

/**
 * Подсветка: по набранным цифрам — первый вариант, подпись которого с них
 * начинается («23» → «23:00»); иначе выбранное значение; иначе ничего (-1).
 */
export function highlightFor<T>(options: readonly ComboOption<T>[], text: string, current: T | null): number {
  const digits = text.replace(/\D/g, "");
  if (digits) {
    const i = options.findIndex((o) => o.label.replace(/\D/g, "").startsWith(digits));
    if (i >= 0) return i;
  }
  return current === null ? -1 : options.findIndex((o) => o.value === current);
}

/** Стрелки: шаг по списку без зацикливания; из «ничего» вниз — первый, вверх — последний. */
export function moveHighlight(index: number, delta: 1 | -1, length: number): number {
  if (length === 0) return -1;
  if (index < 0) return delta > 0 ? 0 : length - 1;
  return Math.max(0, Math.min(length - 1, index + delta));
}

/**
 * Enter: набранное руками и разобранное `parse` — оно; иначе подсвеченный
 * вариант; иначе ничего (null). После стрелок `typed` = false — выбор
 * стрелкой важнее набранного.
 */
export function commitOnEnter<T>(
  options: readonly ComboOption<T>[], text: string, typed: boolean, highlighted: number, parse: (text: string) => T | null,
): T | null {
  if (typed && text.trim()) {
    const parsed = parse(text);
    if (parsed !== null) return parsed;
  }
  return options[highlighted]?.value ?? null;
}

/** Красная рамка: набрано не меньше `minLength` знаков, а разобрать нельзя. */
export function typedInvalid<T>(text: string, typed: boolean, parse: (text: string) => T | null, minLength = 3): boolean {
  return typed && text.trim().length >= minLength && parse(text) === null;
}
