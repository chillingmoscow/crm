/**
 * Экран «Резервы» и касса: резерв меняется сам, пока открыта форма или вопрос, а ответ сервера
 * может не прийти вовсе. Чистые правила для обоих случаев.
 */
type Live = { id: string; revision: number; state: string; startMin: number; tableIds: readonly string[] };

/** Ревизия, с которой отправлять дописывание резерва: свежая с экрана, если она новее своей. */
export function liveRevision(list: readonly { id: string; revision: number }[], own: { id: string; revision: number }): number {
  return Math.max(own.revision, list.find((x) => x.id === own.id)?.revision ?? 0);
}

/**
 * Что стало с резервом, пока хостес отвечала на вопрос. `same` — действуем над свежей копией
 * (касса могла лишь дописать гостей); `seated` — уже сидят; `changed` — перенесли или сняли.
 */
export function changedSince<T extends Live>(asked: T, list: readonly T[]): { kind: "same" | "seated" | "changed"; r: T } {
  const live = list.find((x) => x.id === asked.id);
  if (!live) return { kind: "same", r: asked };
  if (live.state === "seated" && asked.state !== "seated") return { kind: "seated", r: live };
  const moved = live.state !== asked.state || live.startMin !== asked.startMin ||
    live.tableIds.join() !== asked.tableIds.join();
  return { kind: moved ? "changed" : "same", r: live };
}

/** Ответ не дольше `ms`: иначе ошибка. Сам запрос не отменяется — запоздавший ответ отбрасывают. */
export function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Сервер не ответил вовремя")), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

/** Через сколько без ответа на сохранение предупреждать. */
export const SLOW_COMMAND_MS = 20_000;
export const NO_ANSWER_TEXT = "Сервер не отвечает. Действие ещё выполняется — не повторяйте его. Если связь не вернётся, обновите страницу и проверьте, записалось ли";

/**
 * Команда без ответа дольше `ms` — предупредить, но не объявлять отказом: запрос не отменить,
 * он ещё может записаться, а следующие шаги (объединить с кассой, записать имя) должны
 * дождаться его ответа. `warn` зовётся при опоздании и возвращает «убрать предупреждение».
 */
export function noticeSlow<A extends unknown[], R>(
  fn: (...args: A) => Promise<R>,
  warn: () => () => void,
  ms = SLOW_COMMAND_MS,
): (...args: A) => Promise<R> {
  return async (...args: A) => {
    let clear: (() => void) | undefined;
    const timer = setTimeout(() => { clear = warn(); }, ms);
    try {
      return await fn(...args);
    } finally {
      clearTimeout(timer);
      clear?.();
    }
  };
}

/**
 * «Подсадить» после пропавшего ответа: сколько гостей отправить. `last` — прошлая попытка,
 * `now` — сколько за столом сейчас. Прежнее или уже целевое число — повторяем прошлую цель;
 * другое — состав менял кто-то ещё, `null`: пусть сотрудник посмотрит сам.
 */
export function joinTarget(last: { from: number; to: number } | undefined, now: number, party: number) {
  if (!last) return { from: now, to: now + party };
  return now === last.from || now === last.to ? last : null;
}
