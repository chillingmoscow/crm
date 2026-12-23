/**
 * Названия чатов для настроек Telegram. Чистый модуль без `server-only`.
 *
 * Сохранённое название не спрашиваем; один и тот же чат спрашиваем один раз.
 * `save` — что запомнить, чтобы в следующий раз не ходить в Telegram. Название
 * чата штрафов отдельной колонки не имеет: берётся из совпавшего чата или
 * спрашивается каждый раз.
 */
export type TitleRow = {
  default_chat_id: string | null;
  default_chat_title: string | null;
  candidate_chat_id: string | null;
  candidate_chat_title: string | null;
};

export type TitleSave = { column: "default" | "candidate"; chatId: string; title: string };

export async function resolveChatTitles(
  row: TitleRow,
  finesChatId: string | null,
  ask: (chatId: string) => Promise<string>,
) {
  const known = new Map<string, string>();
  if (row.default_chat_id && row.default_chat_title) known.set(row.default_chat_id, row.default_chat_title);
  if (row.candidate_chat_id && row.candidate_chat_title) known.set(row.candidate_chat_id, row.candidate_chat_title);

  const wanted = [row.default_chat_id, row.candidate_chat_id, finesChatId].filter((id): id is string => !!id && !known.has(id));
  await Promise.all([...new Set(wanted)].map(async (id) => {
    try { known.set(id, await ask(id)); } catch { /* Без названия останется номер чата. */ }
  }));

  const title = (id: string | null) => (id ? known.get(id) ?? null : null);
  const save: TitleSave[] = [];
  for (const column of ["default", "candidate"] as const) {
    const chatId = row[`${column}_chat_id`];
    const found = title(chatId);
    if (chatId && found && !row[`${column}_chat_title`]) save.push({ column, chatId, title: found });
  }
  return { default: title(row.default_chat_id), candidate: title(row.candidate_chat_id), fines: title(finesChatId), save };
}
