import Link from "next/link";
import { UserRound } from "lucide-react";
import { guestFields } from "@/lib/guests/types";
import type { AuditEventSpec } from "./format";
const labels: Record<string, string> = {
  created: "создал(а) карточку гостя",
  updated: "изменил(а) карточку гостя",
  archived: "переместил(а) гостя в архив",
  restored: "восстановил(а) гостя",
  source_updated: "обновил(а) базу гостей из Quick Resto",
  rules_saved: "изменил(а) настройки гостей",
  taste_saved: "изменил(а) вкусовые категории гостей",
  read_requested: "запросил(а) обновление гостей",
  notification_sent: "отправил(а) уведомление о госте",
  legacy_imported: "перенёс(ла) сведения гостей из Glide",
  notion_imported: "перенёс(ла) гостей из Notion",
  note_added: "оставил(а) заметку о госте",
  note_deleted: "удалил(а) заметку о госте",
  friend_added: "отметил(а) знакомство гостя",
  friend_removed: "снял(а) знакомство гостя",
  merged: "объединил(а) карточки гостей",
  dup_kept: "решил(а), что это разные гости",
  notion_pref_removed: "удалил(а) отметку Notion у гостя",
  notion_games_moved: "перенёс(ла) игры гостей из Notion в анкету",
  deleted: "удалил(а) карточки гостей",
  contacted: "отметил(а) контакт с гостем",
  dnd_set: "отметил(а) «Не беспокоить» у гостя",
  dnd_cleared: "снял(а) «Не беспокоить» у гостя",
};
/** Канал «Связались» в журнале — как в окне «Кого вернуть». */
const contactChannels: Record<string, string> = {
  call: "Звонок",
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  other: "Другое",
};
/** Числа пакета переноса из Notion — в порядке показа. */
const notionCounts: [string, string][] = [
  ["created", "Новых карточек"],
  ["enriched", "Дополнено карточек"],
  ["skipped", "Уже перенесено раньше"],
  ["partial", "Дописаны страницы к перенесённым карточкам"],
  ["notes", "Заметок"],
  ["friends", "Знакомств"],
  ["reviews", "Пар на разбор дублей"],
  ["phoneConflicts", "Совпадений телефона на разбор"],
];
export const guestAuditSpecs: Record<string, AuditEventSpec> =
  Object.fromEntries(
    Object.entries(labels).map(([code, label]) => [
      `crm.guest.${code}`,
      {
        icon: UserRound,
        iconClass: "text-brand bg-brand/10",
        buildHeadline: (e) => (
          <>
            {label}
            {e.entity_type === "guest" && typeof e.details.name === "string" ? (
              <>
                {" "}
                <Link
                  className="font-medium hover:underline"
                  href={`/crm/guests/${e.entity_id}`}
                >
                  «{e.details.name}»
                </Link>
              </>
            ) : null}
          </>
        ),
        buildDetails: (e) => (
          <div className="space-y-1 text-xs text-muted-foreground">
            {Array.isArray(e.details.fields) && e.details.fields.length > 0 && (
              <p>
                Изменены поля:{" "}
                {e.details.fields
                  .filter((f): f is string => typeof f === "string")
                  .map((f) => guestFields[f] ?? "Сведения")
                  .join(", ")}
              </p>
            )}
            {typeof e.details.rows === "number" && (
              <p>
                Гостей в источнике: {e.details.rows.toLocaleString("ru-RU")}
              </p>
            )}
            {e.action_code === "crm.guest.source_updated" &&
              typeof e.details.skipped === "number" &&
              e.details.skipped > 0 && (
              <p>
                Клиентов без чеков не перенесено:{" "}
                {e.details.skipped.toLocaleString("ru-RU")}
              </p>
            )}
            {e.action_code === "crm.guest.taste_saved" &&
              typeof e.details.categories === "number" &&
              typeof e.details.groups === "number" &&
              typeof e.details.ignored === "number" && (
              <p>
                Категорий: {e.details.categories}, групп: {e.details.groups}, не считать заказом:{" "}
                {e.details.ignored}
              </p>
            )}
            {e.action_code === "crm.guest.deleted" && typeof e.details.count === "number" && (
              <p>Удалено карточек: {e.details.count.toLocaleString("ru-RU")}</p>
            )}
            {typeof e.details.version === "number" && (
              <p>Версия {e.details.version}</p>
            )}
            {typeof e.details.reason === "string" && <p>{e.details.reason}</p>}
            {typeof e.details.friendName === "string" && <p>Знакомый: {e.details.friendName}</p>}
            {typeof e.details.mergedName === "string" && (
              <p>Объединён с «{e.details.mergedName}»</p>
            )}
            {typeof e.details.otherName === "string" && (
              <p>Вторая карточка: «{e.details.otherName}»</p>
            )}
            {e.details.source === "dup_review" && <p>Из разбора дублей</p>}
            {e.action_code === "crm.guest.notion_pref_removed" && typeof e.details.key === "string" && (
              <p>
                {e.details.key}: {typeof e.details.value === "string" ? e.details.value : "все значения"}
              </p>
            )}
            {e.action_code === "crm.guest.notion_games_moved" && typeof e.details.guests === "number" && (
              <p>Гостей: {e.details.guests.toLocaleString("ru-RU")}</p>
            )}
            {e.action_code === "crm.guest.notion_imported" &&
              notionCounts
                .filter(([key]) => typeof e.details[key] === "number" && e.details[key] > 0)
                .map(([key, text]) => (
                  <p key={key}>
                    {text}: {(e.details[key] as number).toLocaleString("ru-RU")}
                  </p>
                ))}
            {e.action_code === "crm.guest.contacted" && typeof e.details.channel === "string" && (
              <p>
                {contactChannels[e.details.channel] ?? "Другое"}
                {typeof e.details.outcome === "string" && e.details.outcome ? `: ${e.details.outcome}` : ""}
              </p>
            )}
            {typeof e.details.recipients === "number" && (
              <p>Получателей: {e.details.recipients}</p>
            )}
          </div>
        ),
      },
    ]),
  );
