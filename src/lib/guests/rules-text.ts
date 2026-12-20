import { describeGuestStatusRulesChange } from "./status.ts";
import type { GuestRules } from "./types";

const hm = (h: number, m: number) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
const onOff = (v: boolean) => (v ? "вкл." : "выкл.");

/**
 * Что поменялось в настройках гостей — одной строкой для «Истории настроек» (её пишет база
 * как основание версии). Пусто — изменений нет. `groupTitle` — название группы по id.
 */
export function describeGuestRulesChange(
  before: GuestRules,
  after: GuestRules,
  groupTitle: (id: number) => string = (id) => `группа ${id}`,
): string {
  const parts: string[] = [];
  if (before.autoRead !== after.autoRead) parts.push(`Обновлять автоматически: ${onOff(after.autoRead)}`);
  if (before.intervalMinutes !== after.intervalMinutes) parts.push(`интервал ${after.intervalMinutes} мин`);
  if (before.birthdayToday !== after.birthdayToday) parts.push(`напоминание в день рождения: ${onOff(after.birthdayToday)}`);
  if (before.birthdayUpcoming !== after.birthdayUpcoming)
    parts.push(`напоминание заранее: ${onOff(after.birthdayUpcoming)}`);
  if (before.leadDays !== after.leadDays) parts.push(`заранее за ${after.leadDays} дн.`);
  if (before.birthdayHour !== after.birthdayHour || before.birthdayMinute !== after.birthdayMinute)
    parts.push(`время напоминаний о днях рождения ${hm(after.birthdayHour, after.birthdayMinute)}`);
  if (before.groupTransitions !== after.groupTransitions)
    parts.push(`новые гости в группе: ${onOff(after.groupTransitions)}`);
  if (before.groupId !== after.groupId) parts.push(`группа ${groupTitle(after.groupId)}`);
  if (before.groupHour !== after.groupHour || before.groupMinute !== after.groupMinute)
    parts.push(`время уведомлений о новых гостях ${hm(after.groupHour, after.groupMinute)}`);
  // Пороги статусов — по действующим значениям: нет ключа и значение по умолчанию — одно и то же.
  const statuses = describeGuestStatusRulesChange(before.statuses, after.statuses);
  if (statuses) parts.push(statuses);
  const text = parts.join("; ");
  return text ? text[0].toUpperCase() + text.slice(1) : "";
}
