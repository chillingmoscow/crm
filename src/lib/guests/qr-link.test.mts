import { test } from "node:test";
import assert from "node:assert/strict";
import { quickRestoCustomerUrl } from "./qr-link.ts";

test("ссылка на клиента Quick Resto — формат бэк-офиса", () => {
  assert.equal(
    quickRestoCustomerUrl("chilling", 4946),
    "https://chilling.quickresto.ru/#/crm.customer?id=4946&className=ru.edgex.quickresto.modules.crm.customer.CrmCustomer&tab=general",
  );
});

test("без подключения, с чужим логином или неверным id ссылки нет", () => {
  assert.equal(quickRestoCustomerUrl(null, 4946), null);
  assert.equal(quickRestoCustomerUrl("evil.com/x", 4946), null);
  assert.equal(quickRestoCustomerUrl("chilling", null), null);
  assert.equal(quickRestoCustomerUrl("chilling", 0), null);
  assert.equal(quickRestoCustomerUrl("chilling", 1.5), null);
});
