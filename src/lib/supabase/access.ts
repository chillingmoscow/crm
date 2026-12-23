/**
 * Чтение прав и активного заведения: «прав нет» и «база не ответила» — разные
 * ответы. Раньше сбой связи превращался в пустой список прав, и даже владелец
 * видел «Нет доступа» и меню без разделов.
 */

/** Метка на ошибке: по ней экран ошибки пишет про связь. В прод-сборке текст ошибки сервера до браузера не доходит, а `digest` доходит. */
export const UNAVAILABLE_DIGEST = "SHEERLY_UNAVAILABLE";

/** Русский текст показывают и действия (`actionResult`, `errorText`). */
export class AccessUnavailableError extends Error {
  digest = UNAVAILABLE_DIGEST;
  constructor(cause?: unknown) {
    super("Не удалось связаться с сервером. Повторите попытку", { cause });
    this.name = "AccessUnavailableError";
  }
}

type RpcResult = { data: unknown; error: { code?: string; message?: string } | null; status?: number };

/** Отказ по существу: нет входа, вход истёк, нет права на функцию. Это ответ, а не сбой. */
function isRefusal({ error, status }: RpcResult): boolean {
  return status === 401 || status === 403 || error?.code === "42501" || error?.code === "PGRST301";
}

/**
 * Прочитать и при сбое один раз повторить. Отказ — `null`, повторный сбой —
 * `AccessUnavailableError`.
 */
export async function readAccess(
  read: () => PromiseLike<RpcResult>,
  pause: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 250)),
): Promise<unknown> {
  let last: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt) await pause();
    try {
      const result = await read();
      if (!result.error) return result.data;
      if (isRefusal(result)) return null;
      last = result.error;
    } catch (error) {
      last = error;
    }
  }
  throw new AccessUnavailableError(last);
}
