/**
 * Ссылка на карточку клиента в бэк-офисе Quick Resto — единственное место, где задан её
 * формат. `{id}` в шаблоне заменяется id клиента Quick Resto (`qrId` гостя).
 *
 * TODO(владелец): формат адреса карточки клиента пришлёт владелец (Павел). Пока его нет,
 * шаблон пустой: ссылка не строится, и «ID в Quick Resto» показывается обычным текстом.
 * Адрес не угадываем — неверная ссылка хуже её отсутствия. Для сравнения: документы
 * бэк-офиса открываются так — `https://<логин>.quickresto.ru/#/warehouse.documents.discard?id=…`
 * (writeoff-drawer.tsx); у клиента, вероятно, похоже, но это нужно подтвердить.
 */
const QR_CUSTOMER_URL_TEMPLATE: string | null = null;

/** Адрес карточки клиента Quick Resto; null — формат ещё не известен или id неверный. */
export function quickRestoCustomerUrl(qrId: number): string | null {
  if (!QR_CUSTOMER_URL_TEMPLATE || !Number.isSafeInteger(qrId) || qrId <= 0) return null;
  return QR_CUSTOMER_URL_TEMPLATE.replace("{id}", String(qrId));
}
