/**
 * Уборка после смены Telegram во всех организациях человека. Неиспользованные
 * ссылки отзываем всегда: они выданы прежнему аккаунту. Из чатов убираем, только
 * если известно кого (`removeOld`). Сбой одной организации остальным не мешает.
 */
export async function cleanUpOldAccount({ accountIds, removeOld, revokeLinks, removeFromChats, onError }: {
  accountIds: string[];
  removeOld: string | null;
  revokeLinks: (accountId: string) => Promise<{ failed: number }>;
  removeFromChats: (accountId: string, telegramId: string) => Promise<void>;
  onError: (error: unknown) => void;
}): Promise<{ chatsFailed: boolean; linksFailed: boolean }> {
  let chatsFailed = false;
  let linksFailed = false;
  for (const accountId of accountIds) {
    // Сначала ссылки: иначе убранный тут же вернулся бы по своей.
    try {
      if ((await revokeLinks(accountId)).failed) linksFailed = true;
    } catch (error) {
      onError(error);
      linksFailed = true;
    }
    if (removeOld === null) continue;
    try {
      await removeFromChats(accountId, removeOld);
    } catch (error) {
      onError(error);
      chatsFailed = true;
    }
  }
  return { chatsFailed, linksFailed };
}
