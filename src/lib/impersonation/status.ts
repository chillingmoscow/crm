/**
 * Идёт ли просмотр за другого — для действий, которым нельзя ошибиться в сторону
 * «нет». `userId` — проверенный вход, `session` — сессия из cookie (null — не
 * прочиталась). Билет есть, а сверить его не с чем — `unknown`.
 */
export function impersonationStatus(
  ticket: { targetUserId: string; targetSessionId: string } | null,
  userId: string,
  session: { userId: string; sessionId: string | null } | null,
): "none" | "active" | "unknown" {
  if (!ticket) return "none";
  if (!session?.sessionId || session.userId !== userId) return "unknown";
  return ticket.targetUserId === userId && ticket.targetSessionId === session.sessionId ? "active" : "none";
}
