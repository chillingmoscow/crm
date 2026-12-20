/**
 * Остановка процесса (SIGTERM): Next перед выходом ждёт задачи `after()`, а Docker убивает
 * процесс через 10 с. Фоновые шаги после ответа тика (второй опрос открытых заказов, проход
 * бота гостей) спрашивают `isStopping()`, чтобы не начинать новую работу, и спят через
 * `stoppableSleep` — пауза прерывается сразу. Обработчик Next на SIGTERM остаётся: этот
 * только отмечает остановку и будит спящих.
 */
let stopping = false;
const wakers = new Set<() => void>();
process.once("SIGTERM", () => {
  stopping = true;
  for (const wake of wakers) wake();
});

/** Процесс получил SIGTERM. */
export function isStopping(): boolean {
  return stopping;
}

/** Пауза, которую остановка процесса прерывает сразу. */
export function stoppableSleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    if (stopping) return resolve();
    const done = () => {
      clearTimeout(timer);
      wakers.delete(done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    wakers.add(done);
  });
}
