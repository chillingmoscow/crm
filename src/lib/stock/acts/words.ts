// Как называть документ в сообщениях: «Акт проведён», «Накладная проведена».

import { actStatusView } from "./form.ts";

const ACT = {
  title: "Акт",
  posted: "Акт проведён",
  sent: "Акт отправлен и ждёт проведения",
  notAccepted: "Quick Resto пока не принял акт",
  sendFailed: "Не удалось отправить акт в Quick Resto",
  saved: "Акт сохранён",
  rejected: "Акт отклонён",
  rejectedMark: "Отклонён",
  reject: "Отклонить акт",
  rejectSeen: "увидит акт отклонённым с вашей причиной",
  deleted: "Акт удалён",
  delete: "Удалить акт",
  gone: "Акт пропадёт",
  mine: "«Моих актов»",
  draft: "Черновик акта",
  waits: "Акт снова ждёт проведения",
  unpost: "Акт снова будет ждать проведения: его можно будет изменить, отклонить или провести заново",
  loading: "Загружаем акты",
  empty: "Актов пока нет",
  redo: "оформлять заново не нужно",
};

const SUPPLY: typeof ACT = {
  title: "Накладная",
  posted: "Накладная проведена",
  sent: "Накладная отправлена и ждёт проведения",
  notAccepted: "Quick Resto пока не принял накладную",
  sendFailed: "Не удалось отправить накладную в Quick Resto",
  saved: "Накладная сохранена",
  rejected: "Накладная отклонена",
  rejectedMark: "Отклонена",
  reject: "Отклонить накладную",
  rejectSeen: "увидит накладную отклонённой с вашей причиной",
  deleted: "Накладная удалена",
  delete: "Удалить накладную",
  gone: "Накладная пропадёт",
  mine: "«Моих накладных»",
  draft: "Черновик накладной",
  waits: "Накладная снова ждёт проведения",
  unpost: "Накладная снова будет ждать проведения: её можно будет изменить, отклонить или провести заново",
  loading: "Загружаем накладные",
  empty: "Накладных пока нет",
  redo: "вносить заново не нужно",
};

export const actWords = (kind: string) => (kind === "supply" ? SUPPLY : ACT);

const SUPPLY_STATUS: Record<string, string> = {
  posted: "Проведена",
  rejected: "Отклонена",
  saved: "Не отправлена в Quick Resto",
  send_failed: "Не отправлена в Quick Resto",
  send_unknown: "Не отправлена в Quick Resto",
};

/** Статус накладной: те же правила, что у актов, но в женском роде. */
export function supplyStatusView(status: string) {
  const view = actStatusView(status);
  return view && { ...view, label: SUPPLY_STATUS[status] ?? view.label };
}
