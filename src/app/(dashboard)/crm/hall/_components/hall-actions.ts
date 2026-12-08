import { deploySafe } from "@/lib/deploy/client";
import { createActionGate } from "@/lib/hall/action-gate";
import { forgetPrefetchedGuests, prefetchGuest, type GuestCardActions } from "@/components/crm/guest-card";
import * as guests from "../../guests/actions";
import * as server from "../actions";

/**
 * Действия «Зала» для клиента — те же server actions, но учтённые в
 * `actionGate` (`src/lib/hall/action-gate.ts`): пока действие в полёте,
 * `HallClient` не пишет параметры в адрес — `history.replaceState` в Next 15
 * становится ACTION_RESTORE и отбросил бы его. Оборванное действие перестаёт
 * учитываться через 15 с. Панель брони при открытии сервер не зовёт (гость по
 * ссылке ищется в `page.tsx`, точки календаря — только при раскрытом
 * календаре): открытие по ссылке совпадает с чисткой адреса. Компоненты
 * «Зала» берут действия отсюда, не из `../actions`.
 *
 * Пишущие действия — ещё и `deploySafe` (src/lib/deploy/client.ts): сбой из-за
 * выкатки (страница прошлой сборки, обрыв при перезапуске) перезагружает
 * страницу на новую версию, а открытая форма возвращается с черновиком.
 */
export const actionGate = createActionGate();

function track<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return async (...args: A) => {
    const end = actionGate.begin();
    try {
      return await fn(...args);
    } finally {
      end();
    }
  };
}

export const loadHallDay = track(server.loadHallDay);
export const loadHallMonth = track(server.loadHallMonth);
export const loadHallPeriod = track(server.loadHallPeriod);
export const searchGuests = track(server.searchGuests);
/** Команда резерва может поменять гостя (посадка, привязка, номер в карточку): предзагруженные карточки — забыть. */
export const reservationCommand = track(deploySafe(async (...args: Parameters<typeof server.reservationCommand>) => {
  const result = await server.reservationCommand(...args);
  forgetPrefetchedGuests();
  return result;
}));
export const setTableClosedToday = track(deploySafe(server.setTableClosedToday));
export const loadReservationHistory = track(server.loadReservationHistory);
/** Карточка гостя в мини-карточке резерва (`useGuestCard`): действия базы гостей, учтённые в шлюзе. */
export const guestCardActions: GuestCardActions = {
  loadGuest: track(guests.loadGuest),
  saveGuest: track(deploySafe(guests.saveGuest)),
  uploadGuestPhoto: track(guests.uploadGuestPhoto),
  guestNoteCommand: track(deploySafe(guests.guestNoteCommand)),
  guestFriendCommand: track(deploySafe(guests.guestFriendCommand)),
  findGuests: track(guests.findGuests),
};
/** Заметки гостя для карточки резерва. */
export const loadGuestNotes = track(guests.loadGuestNotes);

/** Предзагрузка карточки гостя при наведении на его имя (`prefetchGuest`). */
export function prefetchHallGuest(venueId: string, guestId: string) {
  prefetchGuest(guestCardActions, venueId, guestId);
}
export const cashSeat = track(deploySafe(server.cashSeat));
export const cashSplit = track(deploySafe(server.cashSplit));
export const cashMerge = track(deploySafe(server.cashMerge));
export const cashReturn = track(deploySafe(server.cashReturn));
export const reservationCompanions = track(deploySafe(server.reservationCompanions));
export const seatGuest = track(deploySafe(server.seatGuest));
export const cashAddedGuests = track(server.cashAddedGuests);
export const cashRemoveGuest = track(deploySafe(server.cashRemoveGuest));
export const reservationPass = track(deploySafe(server.reservationPass));
export const reservationHookah = track(deploySafe(server.reservationHookah));
export const deleteReservation = track(deploySafe(server.deleteReservation));
export const correctReservation = track(deploySafe(server.correctReservation));
export const reservationDeletePreview = track(server.reservationDeletePreview);
