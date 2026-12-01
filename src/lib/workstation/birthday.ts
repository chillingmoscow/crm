/**
 * Праздник дня рождения на станции (488): праздновать сейчас — только если база
 * ответила «сегодня день рождения» и «это первое поздравление за день». Второй вход
 * своим ПИНом или «Отметить приход» после праздника получают обычное приветствие.
 * Общий разбор ответа `workstation_check_in` и `workstation_check_in_self`.
 */
export function birthdayNow(row: Record<string, unknown>): boolean {
  return row.birthday === true && row.birthdayFirst === true;
}
