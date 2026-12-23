import { toast } from "sonner";
import { deploySafe } from "@/lib/deploy/client";
import { createActionGate } from "@/lib/hall/action-gate";
import { NO_ANSWER_TEXT, noticeSlow } from "@/lib/hall/live-reservation";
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
 * Пишущие действия — ещё и `write`: `deploySafe` (src/lib/deploy/client.ts) — сбой из-за
 * выкатки (страница прошлой сборки, обрыв при перезапуске) перезагружает
 * страницу на новую версию, а открытая форма возвращается с черновиком; и `noticeSlow`
 * (src/lib/hall/live-reservation.ts) — без ответа сервера дольше 20 с видно предупреждение.
 * Фото гостя — без него: на слабой сети это долго и без зависания.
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

// Одно предупреждение на все опоздавшие команды: убирается, когда ответили все.
let slow = 0;
function warnNoAnswer() {
  slow += 1;
  toast.warning(NO_ANSWER_TEXT, { id: "hall-no-answer", duration: Infinity });
  return () => {
    slow -= 1;
    if (slow === 0) toast.dismiss("hall-no-answer");
  };
}

function write<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  return track(noticeSlow(deploySafe(fn), warnNoAnswer));
}

export const loadHallDay = track(server.loadHallDay);
export const loadHallMonth = track(server.loadHallMonth);
export const loadHallPeriod = track(server.loadHallPeriod);
export const searchGuests = track(server.searchGuests);
/** Команда резерва может поменять гостя (посадка, привязка, номер в карточку): предзагруженные карточки — забыть. */
export const reservationCommand = write(async (...args: Parameters<typeof server.reservationCommand>) => {
  const result = await server.reservationCommand(...args);
  forgetPrefetchedGuests();
  return result;
});
export const setTableClosedToday = write(server.setTableClosedToday);
export const loadReservationHistory = track(server.loadReservationHistory);
/** Карточка гостя в мини-карточке резерва (`useGuestCard`): действия базы гостей, учтённые в шлюзе. */
export const guestCardActions: GuestCardActions = {
  loadGuest: track(guests.loadGuest),
  saveGuest: write(guests.saveGuest),
  uploadGuestPhoto: track(guests.uploadGuestPhoto),
  guestNoteCommand: write(guests.guestNoteCommand),
  guestFriendCommand: write(guests.guestFriendCommand),
  findGuests: track(guests.findGuests),
};
/** Заметки гостя для карточки резерва. */
export const loadGuestNotes = track(guests.loadGuestNotes);
/** Портрет гостя — для номера визита в карточке сидящего резерва. */
export const loadGuestPortrait = track(guests.loadGuestPortrait);

/** Предзагрузка карточки гостя при наведении на его имя (`prefetchGuest`). */
export function prefetchHallGuest(venueId: string, guestId: string) {
  prefetchGuest(guestCardActions, venueId, guestId);
}
export const cashSeat = write(server.cashSeat);
export const cashSplit = write(server.cashSplit);
export const cashMerge = write(server.cashMerge);
export const cashReturn = write(server.cashReturn);
export const swapReservations = write(server.swapReservations);
export const reopenReservation = write(server.reopenReservation);
export const reservationCompanions = write(server.reservationCompanions);
export const seatGuest = write(server.seatGuest);
export const cashAddedGuests = track(server.cashAddedGuests);
export const cashRemoveGuest = write(server.cashRemoveGuest);
export const reservationPass = write(server.reservationPass);
export const reservationHookah = write(server.reservationHookah);
export const deleteReservation = write(server.deleteReservation);
export const correctReservation = write(server.correctReservation);
export const reservationDeletePreview = track(server.reservationDeletePreview);
