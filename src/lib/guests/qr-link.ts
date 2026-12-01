/**
 * Ссылка на карточку клиента в бэк-офисе Quick Resto — единственное место, где задан её
 * формат (прислал владелец 01.12.2026):
 * `https://<логин>.quickresto.ru/#/crm.customer?id=<id>&className=…CrmCustomer&tab=general`.
 * Логин — из подключения Quick Resto аккаунта, как у ссылок на акты списания.
 */
const CUSTOMER_CLASS = "ru.edgex.quickresto.modules.crm.customer.CrmCustomer";

/** Адрес карточки клиента Quick Resto; null — нет подключения, неверный логин или id. */
export function quickRestoCustomerUrl(login: string | null | undefined, qrId: number | null | undefined): string | null {
  if (!login || !/^[-a-z0-9]+$/.test(login)) return null;
  if (qrId == null || !Number.isSafeInteger(qrId) || qrId <= 0) return null;
  return `https://${login}.quickresto.ru/#/crm.customer?id=${qrId}&className=${CUSTOMER_CLASS}&tab=general`;
}
