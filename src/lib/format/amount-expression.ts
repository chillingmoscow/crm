/**
 * Сумма из поля ввода: число («1 200,50») или простое выражение («1200+350», «3*450-100»).
 * Знаки: + − * × / ÷, умножение и деление — раньше сложения. Скобок нет: это поле суммы, а не
 * калькулятор. Незаконченное («1200+») — `null`: форма не должна сохранить половину расчёта.
 */
export function parseAmountExpression(
  raw: string,
  allowNegative = false,
): { value: number | null; expression: boolean } {
  const text = raw
    .replace(/\s/g, "")
    .replace(/,/g, ".")
    .replace(/[−–]/g, "-")
    .replace(/[×х]/g, "*")
    .replace(/÷/g, "/");
  if (/^-?(\d+\.?\d*|\.\d+)$/.test(text)) {
    const n = Number(text);
    return { value: allowNegative ? n : Math.abs(n), expression: false };
  }
  const expression = /\d[-+*/]/.test(text);
  if (!/^-?(\d+\.?\d*|\.\d+)([-+*/](\d+\.?\d*|\.\d+))+$/.test(text)) return { value: null, expression };

  const [first, ...rest] = text.match(/^-?[\d.]+|[-+*/][\d.]+/g) ?? [];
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
  if (!Number.isFinite(value) || (!allowNegative && value < 0)) return { value: null, expression };
  return { value, expression };
}
