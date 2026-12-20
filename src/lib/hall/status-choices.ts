import type { HallReservation, ReservationState } from "./types";

/**
 * Что делает пункт выпадашки статуса в карточке резерва: обычные шаги — теми же действиями, что
 * кнопки карточки («Пришли» с вопросом об опоздании, «Закрыть стол», окна неявки и отмены с
 * причиной); шаг назад — `reopen` (`crm_reservation_reopen`, миграция 524) с подтверждением.
 */
export type StatusStep = "arrive" | "finish" | "no_show" | "cancel" | "reopen";

export type StatusChoice = { state: ReservationState; label: string; step: StatusStep | null };

/** Названия статусов в выпадашке — как у бейджа (`reservationBadge`), но без счётчиков и «?». */
export const STATE_LABEL: Record<ReservationState, string> = {
  booked: "Ждём",
  seated: "Сидят",
  finished: "Завершена",
  no_show: "Не пришли",
  cancelled: "Отменена",
};

type Ctx = {
  isToday: boolean;
  isPast: boolean;
  /** «Сейчас», минуты рабочего дня на экране. */
  nowMin: number;
  canManage: boolean;
  canCancel: boolean;
};

type Row = Pick<HallReservation, "state" | "channel" | "carriedFrom" | "cash" | "startMin">;

/**
 * Пункты выпадашки: текущий статус (без действия) и куда из него можно перейти. Пусто —
 * выпадашки нет, только бейдж. Прошедший день и гости прошлого дня (`carriedFrom`) — без неё:
 * там закрывают оставшееся кнопками карточки (неявка, «Закрыть стол» со временем ухода).
 *
 * Шаг назад база разрешает в любое время сегодня (не только своё действие за 5 минут):
 * сидят → ждём — не у посадки без резерва и не у прихода по кассе (там «Это другие гости»);
 * ушли → сидят; отменён и не пришли → ждём — с правом отмены, сегодня и позже.
 */
export function statusChoices(r: Row, ctx: Ctx): StatusChoice[] {
  if (ctx.isPast || r.carriedFrom) return [];
  const go = (state: ReservationState, step: StatusStep): StatusChoice => ({ state, label: STATE_LABEL[state], step });
  const out: StatusChoice[] = [];
  const m = ctx.canManage;
  switch (r.state) {
    case "booked":
      if (m && ctx.isToday) out.push(go("seated", "arrive"));
      if (m && ctx.isToday && ctx.nowMin >= r.startMin) out.push(go("no_show", "no_show"));
      if (m) out.push(go("cancelled", "cancel"));
      break;
    case "seated":
      if (m && ctx.isToday && r.channel !== "walk_in" && r.cash?.kind !== "arrival") out.push(go("booked", "reopen"));
      if (m) out.push(go("finished", "finish"));
      break;
    case "finished":
      if (m && ctx.isToday) out.push(go("seated", "reopen"));
      break;
    case "cancelled":
    case "no_show":
      if (ctx.canCancel) out.push(go("booked", "reopen"));
      break;
  }
  if (out.length === 0) return [];
  const current: StatusChoice = { state: r.state, label: STATE_LABEL[r.state], step: null };
  const order: ReservationState[] = ["booked", "seated", "finished", "no_show", "cancelled"];
  return [current, ...out].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
}

/** Подтверждение шага назад: заголовок, пояснение, кнопка. */
export function reopenQuestion(from: ReservationState, tableCodes: readonly string[]): { title: string; description: string; confirmLabel: string } {
  const tables = tableCodes.length > 1 ? `столы ${tableCodes.join(", ")} останутся` : `стол ${tableCodes[0] ?? ""} останется`;
  if (from === "seated") {
    return {
      title: "Гости ещё не пришли?",
      description: `Резерв снова будет ждать гостей, ${tables} за ним. Отметка прихода и опоздание сотрутся.`,
      confirmLabel: "Ещё не пришли",
    };
  }
  if (from === "finished") {
    return {
      title: "Гости ещё за столом?",
      description: "Стол снова будет занят этими гостями, время ухода сотрётся.",
      confirmLabel: "Вернуть за стол",
    };
  }
  return {
    title: from === "cancelled" ? "Вернуть отменённый резерв?" : "Снять отметку «Не пришли»?",
    description: "Резерв снова будет ждать гостей и держать свой стол. Если стол за это время занял другой резерв, вернуть не получится.",
    confirmLabel: "Вернуть резерв",
  };
}
