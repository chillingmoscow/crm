import type { CandidateStatus } from "./types.ts";

/** Этапы, на которых с кандидатом ещё работают. */
export const ACTIVE_STAGES = ["new", "review", "interview", "trial"] as const satisfies readonly CandidateStatus[];

/**
 * Какие статусы показывает таблица кандидатов. Без выбора — только анкеты в
 * работе: отказы копятся годами и закрывали бы тех, кому нужно ответить.
 * Поиск без выбранного статуса ищет и среди отказов (`null` — без условия):
 * человека, который пишет снова, находят по имени или телефону.
 */
export function listStatuses(
  status: string | string[] | undefined,
  search: string | undefined,
): string[] | null {
  const chosen = Array.isArray(status) ? status : status ? [status] : [];
  if (chosen.length) return chosen;
  return search?.trim() ? null : [...ACTIVE_STAGES];
}
