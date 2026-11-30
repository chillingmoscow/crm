import { reservationPhrase } from "../audit/crm-hall-text.ts";
import { genderizeText, type ActorGender } from "../audit/gender.ts";

/** Строка журнала резерва (`audit_logs`, `crm.reservation.*`) — как её отдаёт `listAuditEvents`. */
export type ReservationLogRow = {
  id: string;
  action_code: string;
  details: Record<string, unknown>;
  created_at: string;
  actor: { name: string; gender?: string | null } | null;
};

/** Событие истории резерва для боковой панели: кто, что сделал, когда, подробности. */
export type ReservationHistoryItem = {
  id: string;
  /** Глагол события (`created`, `moved`, …) — значок строки. */
  verb: string;
  /** «Создала резерв», «Пересадил гостей со стола 4 за стол 5». */
  text: string;
  lines: string[];
  /** Кто сделал; null — система (фоновая задача). */
  actor: string | null;
  at: string;
};

const gender = (g: string | null | undefined): ActorGender => (g === "male" || g === "female" ? g : null);

/**
 * История резерва по порядку — от создания к последнему изменению: так её читают как
 * рассказ («кто принял резерв, кто пересадил»). Фразы — те же, что в общем журнале.
 */
export function reservationHistory(rows: ReservationLogRow[]): ReservationHistoryItem[] {
  return rows
    .filter((r) => r.action_code.startsWith("crm.reservation."))
    .map((r) => {
      const phrase = reservationPhrase(r.action_code, r.details ?? {});
      const text = genderizeText(phrase.text, gender(r.actor?.gender));
      return {
        id: r.id,
        verb: r.action_code.split(".").at(-1) ?? "",
        text: text.charAt(0).toUpperCase() + text.slice(1),
        lines: phrase.lines,
        actor: r.actor?.name ?? null,
        at: r.created_at,
      };
    })
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1));
}
