import { BankError, moscowDay, NoStatementError, shiftDay } from "./normalize.ts";
import { nextStep } from "./schedule.ts";
import type { BankConnection, BankCredentials, BankDay } from "./types.ts";

/** Что читать дальше; null — перечитывали один день отдельно, очередь прежняя. */
export type NextDay = { next: string; complete: boolean; deep: boolean };
export type LoadedDay = BankDay & { day: string; balanceAt: string; final: boolean; step: NextDay | null };
export type LoadResult = { operations: number; step: NextDay | null };

/** Всё внешнее: банк, хранилище ключей, база. Порядок шагов проверяет `load-day.test.mts`. */
export type LoadPorts = {
  credentials: () => BankCredentials;
  refresh: (c: BankCredentials) => Promise<BankCredentials>;
  /** true — ключи записаны. */
  storeCredentials: (c: BankCredentials) => Promise<boolean>;
  verify: (c: BankCredentials) => Promise<void>;
  fetchDay: (c: BankCredentials, day: string) => Promise<BankDay>;
  commit: (day: LoadedDay) => Promise<void>;
  /** За сегодня у банка ещё нет сводки: проход закончен, день не пишем. */
  skip: (step: NextDay) => Promise<void>;
  now: () => Date;
};

/** Ключ Сбера считаем истёкшим за две минуты до срока. */
const TOKEN_RESERVE_MS = 120_000;

/**
 * Загружает один день: ключи → проверка владельца → выписка → запись. Любой сбой — исключение без
 * записи. `only` — перечитать этот день отдельно от очереди.
 */
export async function loadBankDay(connection: Pick<BankConnection, "provider" | "next_day" | "sync_from" | "deep_read_on" | "verified_at">, ports: LoadPorts, only: string | null = null): Promise<LoadResult> {
  let credentials = ports.credentials();
  const sber = connection.provider === "sber";
  let refreshed = false;

  const refresh = async () => {
    credentials = await ports.refresh(credentials);
    refreshed = true;
    // Прежний ключ обновления Сбер гасит, поэтому новый пишем ДО следующего запроса. Сбой записи
    // повторяем; если не вышло — стоп: прежний ключ принимается ещё час, и следующая попытка пройдёт.
    for (let attempt = 0; attempt < 3; attempt++) if (await ports.storeCredentials(credentials)) return;
    throw new BankError("Не удалось сохранить обновлённые ключи. Загрузка повторится через несколько минут.", 0, null, "temporary");
  };
  const ask = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (e) {
      // Ключ мог истечь раньше заявленного срока: одно обновление и один повтор.
      if (!sber || refreshed || !(e instanceof BankError) || e.status !== 401) throw e;
      await refresh();
      return run();
    }
  };

  if (sber && (credentials.expiresAt ?? 0) < ports.now().getTime() + TOKEN_RESERVE_MS) await refresh();
  if (!connection.verified_at) await ask(() => ports.verify(credentials));

  const today = moscowDay(ports.now());
  const day = only ?? (connection.next_day > today ? today : connection.next_day);
  const step = only ? null : nextStep(day, today, connection.sync_from, connection.deep_read_on);
  let statement: BankDay;
  try {
    statement = await ask(() => ports.fetchDay(credentials, day));
  } catch (e) {
    if (!(e instanceof NoStatementError) || day < today || !step) throw e;
    await ports.skip(step);
    return { operations: 0, step };
  }
  await ports.commit({
    ...statement, day, final: day < today, step,
    // Т‑Банк отдаёт остаток на сейчас, Сбер — на конец дня выписки.
    balanceAt: !sber || day === today ? ports.now().toISOString() : `${shiftDay(day, 1)}T00:00:00+03:00`,
  });
  return { operations: statement.operations.length, step };
}

/** Через сколько минут пробовать снова. Замена ключей владельцем запускает загрузку сразу. */
export function retryMinutes(e: BankError): number {
  if (e.kind !== "temporary") return 60;
  return e.status === 202 ? 3 : e.status === 429 ? 15 : 5;
}
