"use client";

import { setDeployIdentity } from "@/lib/deploy/client";

/**
 * Кто вошёл — для черновиков безопасной выкатки (src/lib/deploy/client.ts):
 * черновики и ключи запросов привязаны к человеку и заведению, станция
 * обновляется на новую версию сама, обычный вход — по плашке.
 *
 * Значение ставится прямо при отрисовке (идемпотентно), а компонент стоит в
 * dashboard-layout раньше страницы: формы, открывающиеся с черновиком, уже
 * знают владельца при первой отрисовке. Рендерит null.
 */
export function DeployIdentity({ userId, venueId, station }: { userId: string; venueId: string | null; station: boolean }) {
  setDeployIdentity({ userId, venueId, station });
  return null;
}
