/** Сумма из поля не прочиталась — так об этом говорят полоса «Сохранить» и ошибки форм. */
export const AMOUNT_INVALID = "Проверьте сумму: расчёт не закончен или введено не число";

/**
 * Из поля суммы пришло `NaN`: текст есть, а суммы из него не вышло. Пустое поле — `null`, это
 * другое. Форма, где сумма необязательна, обязана проверить это перед сохранением: иначе
 * незаконченный расчёт запишется как «суммы нет».
 */
export const isAmountInvalid = (value: number | null | undefined) =>
  typeof value === "number" && Number.isNaN(value);

/** Ошибка формы, если хотя бы одна из сумм не прочиталась; `null` — все прочитались. */
export const amountsError = (...values: (number | null | undefined)[]) =>
  values.some(isAmountInvalid) ? AMOUNT_INVALID : null;

export type ParsedAmount = {
  /** Сумма; `null` — поле пустое; `NaN` — введено не число или расчёт не закончен. */
  value: number | null;
  /** Введён расчёт, а не одно число: рядом с полем показываем итог. */
  expression: boolean;
  /** Почему суммы нет: текст под полем. */
  error: string | null;
};

const NUMBER = String.raw`(?:\d+\.?\d*|\.\d+)`;
const SINGLE = new RegExp(`^[-+]?${NUMBER}$`);
const EXPRESSION = new RegExp(`^[-+]?${NUMBER}(?:[-+*/]${NUMBER})+$`);

/**
 * Сумма из поля ввода: число («1 200,50», «+1 500») или простое выражение («1200+350»,
 * «3*450-100»). Знаки: + − * × / ÷, умножение и деление — раньше сложения. Скобок нет: это поле
 * суммы, а не калькулятор. Незаконченное («1200+») — `NaN`, а не пусто: форма не должна ни
 * сохранить половину расчёта, ни принять её за «суммы нет».
 */
export function parseAmountExpression(raw: string, allowNegative = false): ParsedAmount {
  const text = raw
    .replace(/\s/g, "")
    .replace(/,/g, ".")
    .replace(/[−–]/g, "-")
    .replace(/[×х]/g, "*")
    .replace(/÷/g, "/");
  if (!text) return { value: null, expression: false, error: null };
  if (SINGLE.test(text)) {
    const n = Number(text);
    return { value: allowNegative ? n : Math.abs(n), expression: false, error: null };
  }
  const expression = /\d[-+*/]/.test(text);
  const fail = (error: string): ParsedAmount => ({ value: NaN, expression, error });
  if (!EXPRESSION.test(text)) {
    return fail(expression ? "Закончите расчёт или введите сумму числом" : "Введите сумму числом");
  }

  const [first, ...rest] = text.match(/^[-+]?[\d.]+|[-+*/][\d.]+/g) ?? [];
  const terms = [Number(first)];
  for (const token of rest) {
    const n = Number(token.slice(1));
    const last = terms.length - 1;
    if (token[0] === "*") terms[last] *= n;
    else if (token[0] === "/") terms[last] /= n;
    else terms.push(token[0] === "-" ? -n : n);
  }
  // До копеек: 0,1+0,2 не должно дать 0,30000000000000004.
  const value = Math.round(terms.reduce((a, b) => a + b, 0) * 100) / 100;
  if (!Number.isFinite(value)) return fail("На ноль делить нельзя");
  if (!allowNegative && value < 0) return fail("Сумма не может быть меньше нуля");
  return { value, expression, error: null };
}
