/**
 * Правило нового пароля — одно на регистрацию, приглашение и смену пароля,
 * и одно и то же для проверки формы и для полоски под полем: иначе полоска
 * хвалит пароль («Надёжный»), а отправка его не принимает. При входе правило
 * не проверяем: старые пароли продолжают работать.
 */

export type PasswordRule = {
  /** Чего не хватает — строчными, для подсказки «нужно …». */
  need: string;
  test: (password: string) => boolean;
};

export const PASSWORD_MIN_LENGTH: PasswordRule = {
  need: "минимум 8 символов",
  test: (password) => password.length >= 8,
};

export const PASSWORD_LETTER: PasswordRule = {
  need: "хотя бы одна буква",
  test: (password) => /\p{L}/u.test(password),
};

export const PASSWORD_DIGIT: PasswordRule = {
  need: "хотя бы одна цифра",
  test: (password) => /\d/.test(password),
};

export const PASSWORD_RULES: readonly PasswordRule[] = [
  PASSWORD_MIN_LENGTH,
  PASSWORD_LETTER,
  PASSWORD_DIGIT,
];

/** Правило целиком: подсказка под пустым полем и текст ошибки. */
export const PASSWORD_RULE_TEXT = "Минимум 8 символов, среди них буква и цифра";

export function isPasswordAcceptable(password: string): boolean {
  return PASSWORD_RULES.every((rule) => rule.test(password));
}

export type PasswordLevel = 1 | 2 | 3 | 4;

/**
 * Надёжность 1–4 по длине и разнообразию символов. Пока не выполнено
 * хоть одно правило, оценка не выше 1 («Слабый»), и `unmet` — первое
 * невыполненное правило. Пустой пароль — `level: null`.
 */
export function passwordStrength(
  password: string,
): { level: PasswordLevel | null; unmet: PasswordRule | null } {
  if (!password) return { level: null, unmet: null };
  const unmet = PASSWORD_RULES.find((rule) => !rule.test(password)) ?? null;
  if (unmet) return { level: 1, unmet };
  let score = 0;
  if (password.length >= 8) score++;
  if (password.length >= 12) score++;
  if (/\p{Lu}/u.test(password) && /\p{Ll}/u.test(password)) score++;
  if (/\d/.test(password)) score++;
  if (/[^\p{L}\d]/u.test(password)) score++;
  const level: PasswordLevel = score <= 1 ? 1 : score === 2 ? 2 : score === 3 ? 3 : 4;
  return { level, unmet: null };
}
