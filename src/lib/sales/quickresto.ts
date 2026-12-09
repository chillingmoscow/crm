import "server-only";
import {
  callQuickRestoBackOfficeData,
  QuickRestoRateLimitError,
  quickRestoFetch,
} from "@/lib/integrations/quickresto/client";
import {
  getConnection,
  withBackOfficeSession,
  type QuickRestoConnection,
} from "@/app/(dashboard)/inventory/actions-shared";
import { decryptSecret } from "@/lib/integrations/crypto";
import { isQuickRestoLogin, QUICK_RESTO_LOGIN_ERROR } from "@/lib/integrations/quickresto/login";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { dayWindow, addDays } from "./time";
import type { SalesSettings } from "./types";
import { salesRead, SalesRateLimitError } from "./rate-limit";
import { HISTORY_PAGE } from "@/lib/hall/order-history";

export { getConnection };

/**
 * Запрос к публичному API Quick Resto (Basic) через общую очередь аккаунта (`salesRead`).
 * `path` — часть адреса после `/platform/online/api/`. Логин — имя слоя в адресе, поэтому
 * проверяется перед запросом. 429 — `SalesRateLimitError` с паузой из `Retry-After`
 * (30 с … 15 мин). `notAfter` — очередь отпустила запрос позже этого момента: не идём
 * (`OpenOrdersReadError("skipped")`). `startedAt` — начало самого запроса, без ожидания в очереди.
 */
async function publicRequest(
  connection: QuickRestoConnection,
  accountId: string,
  path: string,
  options: { filters?: unknown[]; timeoutMs: number; retryNetwork?: boolean; notAfter?: number; queue?: string },
): Promise<{ response: Response; startedAt: number }> {
  if (!isQuickRestoLogin(connection.login)) throw new Error(QUICK_RESTO_LOGIN_ERROR);
  const password = decryptSecret({
    encrypted: connection.password_encrypted,
    iv: connection.password_iv,
    tag: connection.password_tag,
  });
  const { filters } = options;
  let startedAt = Date.now();
  const response = await salesRead(options.queue ?? accountId, () => {
    startedAt = Date.now();
    if (options.notAfter !== undefined && startedAt > options.notAfter)
      return Promise.reject(new OpenOrdersReadError("skipped"));
    return quickRestoFetch(
      `https://${connection.login}.quickresto.ru/platform/online/api/${path}`,
      {
        method: filters ? "POST" : "GET",
        cache: "no-store",
        headers: {
          Authorization: `Basic ${Buffer.from(`${connection.login}:${password}`).toString("base64")}`,
          "Content-Type": "application/json",
        },
        body: filters ? JSON.stringify({ filters }) : undefined,
      },
      { timeoutMs: options.timeoutMs, retryNetwork: options.retryNetwork },
    );
  });
  if (response.status === 429) {
    await response.body?.cancel();
    const raw = response.headers.get("retry-after");
    const delay =
      raw && /^\d+$/.test(raw)
        ? Number(raw) * 1000
        : raw
          ? Date.parse(raw) - Date.now()
          : 60000;
    throw new SalesRateLimitError(
      Number.isFinite(delay)
        ? Math.max(30000, Math.min(delay, 15 * 60000))
        : 60000,
    );
  }
  return { response, startedAt };
}

/** Ожидание ответа на опрос открытых заказов, мс: дольше — сбой, состояние столов не меняем. */
export const OPEN_ORDERS_TIMEOUT_MS = 12_000;

/**
 * Сбой чтения открытых заказов — вид без данных ответа (для лога): `skipped` — очередь
 * отпустила запрос слишком поздно для тика, `http` — код ответа, `timeout`, `network`, `parse`.
 */
export class OpenOrdersReadError extends Error {
  constructor(public kind: "skipped" | "timeout" | "network" | "http" | "parse", public status?: number) {
    super(`Quick Resto: открытые заказы не прочитаны (${kind}${status ? ` ${status}` : ""})`);
  }
}

/** Тело ответа не дольше `ms`; не успели — поток закрывается, а не висит. */
async function readBodyWithin(response: Response, ms: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<"expired">((resolve) => {
    timer = setTimeout(() => resolve("expired"), Math.max(0, ms));
  });
  try {
    for (;;) {
      const chunk = await Promise.race([reader.read(), expired]);
      if (chunk === "expired") {
        await reader.cancel().catch(() => {});
        throw new OpenOrdersReadError("timeout");
      }
      if (chunk.done) return text + decoder.decode();
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Открытые заказы Quick Resto (`front.openorders`) — для «Занят по кассе» в «Резервах».
 * Без повторов при сбое сети: следующий опрос — через 30 с. `elapsedMs` — время запроса и
 * чтения ответа (без очереди аккаунта): по нему решают, верить ли ответу (`trustOpenOrders`).
 * `deadline` — срок тика: запрос, который очередь отпустила позже `deadline − 12 с`, не идёт.
 * Сбои — `OpenOrdersReadError` (429 — `SalesRateLimitError`).
 */
export async function readOpenOrders(
  connection: QuickRestoConnection,
  accountId: string,
  deadline?: number,
): Promise<{ raw: unknown; elapsedMs: number }> {
  let sent: { response: Response; startedAt: number };
  try {
    sent = await publicRequest(connection, accountId, "list?moduleName=front.openorders", {
      timeoutMs: OPEN_ORDERS_TIMEOUT_MS,
      retryNetwork: false,
      // Своя очередь: долгий отчёт продаж или гостей не замораживает столы.
      queue: `${accountId}:orders`,
      notAfter: deadline === undefined ? undefined : deadline - OPEN_ORDERS_TIMEOUT_MS,
    });
  } catch (e) {
    if (e instanceof SalesRateLimitError || e instanceof OpenOrdersReadError) throw e;
    if (e instanceof Error && e.message === QUICK_RESTO_LOGIN_ERROR) throw e;
    throw new OpenOrdersReadError(e instanceof Error && /timed out/i.test(e.message) ? "timeout" : "network");
  }
  const { response, startedAt } = sent;
  if (!response.ok) {
    await response.body?.cancel();
    throw new OpenOrdersReadError("http", response.status);
  }
  // Заголовки пришли — тело ждём не дольше остатка того же срока.
  const text = await readBodyWithin(response, OPEN_ORDERS_TIMEOUT_MS - (Date.now() - startedAt));
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new OpenOrdersReadError("parse");
  }
  return { raw, elapsedMs: Date.now() - startedAt };
}
/**
 * Слой бэк-офиса из подключения. Логин и адрес проверяются до запроса: они задают хост, куда
 * уходит токен.
 */
function backOfficeLayerOf(connection: QuickRestoConnection): string {
  if (!isQuickRestoLogin(connection.login)) throw new Error(QUICK_RESTO_LOGIN_ERROR);
  if (!connection.backoffice_base_url) return connection.login;
  const origin = new URL(connection.backoffice_base_url);
  if (origin.protocol !== "https:" || !/^[-a-z0-9]+\.quickresto\.ru$/.test(origin.hostname))
    throw new Error("Некорректный адрес бэк-офиса Quick Resto");
  return origin.hostname.split(".")[0];
}

/**
 * Бэк-офис: открытые заказы и история заказа (только чтение, «Резервы»). `id` из списка живёт
 * недолго — историю читают сразу после списка.
 */
export function openOrderHistorySource(connection: QuickRestoConnection, accountId: string) {
  const admin = asLooseDb(createAdminClient());
  const layerName = backOfficeLayerOf(connection);
  const read = (path: string, query: Record<string, string | number>) =>
    // Своя очередь: чтение историй не задерживает минутный опрос столов.
    salesRead(`${accountId}:history`, () =>
      withBackOfficeSession({
        connection,
        admin,
        run: (authorization) =>
          callQuickRestoBackOfficeData<unknown>({
            layerName,
            authorization,
            path,
            query: { start: 0, count: HISTORY_PAGE, ...query, timeZone: 0 },
          }),
      }),
    );
  return {
    orders: () => read("front.openorders/select", {}),
    history: (id: number, start = 0) =>
      read("front.openorders.history/select", {
        start,
        ownerContextId: id,
        ownerContextClassName: "ru.edgex.quickresto.modules.front.openorders.OpenOrderInfo",
      }),
  };
}

export function salesSource(
  connection: QuickRestoConnection,
  settings: SalesSettings,
  date: string,
  snapshotAt?: string,
) {
  const window = dayWindow(date, settings.timezone, settings.day_start_hour);
  if (snapshotAt) window.end = Math.min(window.end, Date.parse(snapshotAt));
  const admin = asLooseDb(createAdminClient());
  const backOfficeLayer = backOfficeLayerOf(connection);
  const publicRead = async (
    module: string,
    id?: number,
    filters?: unknown[],
    options: { missingOk?: boolean } = {},
  ) => {
    const q = new URLSearchParams({ moduleName: module });
    if (id !== undefined) q.set("objectId", String(id));
    const { response } = await publicRequest(
      connection,
      settings.account_id,
      `${id === undefined ? "list" : "read"}?${q}`,
      { filters, timeoutMs: 20000 },
    );
    // Карточки, которой нет, Quick Resto отвечает страницей ошибки Tomcat с кодом 500
    // (проверено 30.11.2026 на клиенте). Вызывающий отличает это от сбоя сам.
    if (options.missingOk && response.status === 500) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok)
      throw new Error(`Quick Resto: ошибка чтения (${response.status})`);
    return response.json();
  };
  const backRead = (
    path: string,
    query: Record<string, string | number | (string | number)[]>,
  ) =>
    salesRead(settings.account_id, () =>
      withBackOfficeSession({
        connection,
        admin,
        run: (authorization) =>
          callQuickRestoBackOfficeData<Record<string, unknown>>({
            layerName: backOfficeLayer,
            authorization,
            path,
            query,
          }),
      }),
    ).catch((e: unknown) => {
      // Полосы продаж различают ограничение частоты по одному виду ошибки: иначе 429 бэк-офиса
      // засчитывался бы сбоем и после трёх раз ронял задачу дня.
      if (e instanceof QuickRestoRateLimitError) throw new SalesRateLimitError();
      throw e;
    });
  const guestPage = (start: number) => {
    if (!Number.isSafeInteger(start) || start < 0)
      throw new Error("Проверьте страницу гостей");
    return backRead("report.datasources.bonuses/select", {
      vid: 29,
      mode: "allTime",
      start,
      count: 500,
      businessDayOffsetInMs: settings.day_start_hour * 3600000,
      timeZone: 0,
    });
  };
  return {
    orders: (start: number) =>
      backRead("front.orders.orderinfoweb/select", {
        start,
        count: 150,
        "filterField[]": ["createDate", "createDate", "returned"],
        "filterOperator[]": ["range", "range", "eq"],
        "filterValue[]": [window.start, window.end, "false"],
        businessDayOffsetInMs: settings.day_start_hour * 3600000,
        timeZone: 0,
      }),
    staff: guestPage,
    guests: guestPage,
    guestGroups: () => publicRead("crm.customer.group"),
    // Накопления бонусов всех клиентов по убыванию id операции (статистика клиентов,
    // src/lib/guests/qr-stats.ts).
    accrualPage: (start: number, count: number) => {
      if (
        !Number.isSafeInteger(start) ||
        start < 0 ||
        !Number.isSafeInteger(count) ||
        count < 1 ||
        count > 5000
      )
        throw new Error("Проверьте страницу накоплений");
      return backRead("crm.customer.accrual/select", {
        start,
        count,
        businessDayOffsetInMs: settings.day_start_hour * 3600000,
        timeZone: 0,
      });
    },
    // Карточка клиента (дата регистрации createTime); null — клиента нет.
    customer: (id: number) => {
      if (!Number.isSafeInteger(id) || id <= 0)
        throw new Error("Проверьте клиента Quick Resto");
      return publicRead("crm.customer", id, undefined, {
        missingOk: true,
      }) as Promise<Record<string, unknown> | null>;
    },
    supplyCompanies: () => publicRead("warehouse.store"),
    supplyPage: (start: number) => {
      if (!Number.isSafeInteger(start) || start < 0)
        throw Error("Проверьте страницу накладных");
      return backRead("warehouse.documents.incoming/select", {
        start,
        count: 500,
      });
    },
    supplies: () => publicRead("warehouse.documents.incoming"),
    detail: (id: number) =>
      publicRead("front.orders", id) as Promise<Record<string, unknown>>,
    // Чек истории гостей: null — Quick Resto чека уже нет.
    detailOrNull: (id: number) => {
      if (!Number.isSafeInteger(id) || id <= 0)
        throw new Error("Проверьте чек Quick Resto");
      return publicRead("front.orders", id, undefined, {
        missingOk: true,
      }) as Promise<Record<string, unknown> | null>;
    },
    payments: (id: number, start: number) => {
      if (
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        !Number.isSafeInteger(start) ||
        start < 0
      )
        throw new Error("Проверьте чек и страницу платежей");
      return backRead("front.orders.payment/select", {
        start,
        count: 150,
        ownerContextId: id,
        ownerContextClassName:
          "ru.edgex.quickresto.modules.front.orders.orderinfoweb.OrderInfoWeb",
        businessDayOffsetInMs: settings.day_start_hour * 3600000,
        timeZone: 0,
      });
    },
    // Два календарных дня: рабочий день идёт через полночь. Отчёты вне
    // окна рабочего дня отсекает zReportIdsInWindow (как у контроля кассы).
    zList: () =>
      publicRead("front.zreport", undefined, [
        {
          field: "localOpenedTime",
          operation: "range",
          value: { since: date, till: addDays(date, 2) },
        },
      ]) as Promise<Record<string, unknown>[]>,
    cashControlList: () =>
      publicRead("front.zreport", undefined, [
        {
          field: "localOpenedTime",
          operation: "range",
          value: { since: date, till: addDays(date, 2) },
        },
      ]) as Promise<Record<string, unknown>[]>,
    zDetail: (id: number) =>
      publicRead("front.zreport", id) as Promise<Record<string, unknown>>,
    hookah: () =>
      backRead("report.datasources.sales/select", {
        vid: settings.hookah_report_id,
        mode: "dateFilter",
        "extParams[className]": "DateFilter",
        "extParams[dateRange][start]": window.start,
        "extParams[dateRange][end]": window.end,
        "extParams[dateFrom]": window.start,
        "extParams[dateTo]": window.end,
        businessDayOffsetInMs: settings.day_start_hour * 3600000,
        timeZone: 0,
      }),
    statisticsReport: (
      reportId: number,
      range: { start: number; end: number },
    ) => {
      if (
        !Number.isSafeInteger(reportId) ||
        reportId <= 0 ||
        !Number.isSafeInteger(range.start) ||
        !Number.isSafeInteger(range.end) ||
        range.start >= range.end
      )
        throw new Error("Проверьте источник и период отчёта");
      return backRead("report.datasources.sales/select", {
        vid: reportId,
        mode: "dateFilter",
        "extParams[className]": "DateFilter",
        "extParams[dateRange][start]": range.start,
        "extParams[dateRange][end]": range.end,
        "extParams[dateFrom]": range.start,
        "extParams[dateTo]": range.end,
        businessDayOffsetInMs: settings.day_start_hour * 3600000,
        timeZone: 0,
      });
    },
    cashMovements: (since: string, till: string) =>
      publicRead("front.encashment", undefined, [
        {
          field: "serverRegisterTime",
          operation: "range",
          value: { since, till },
        },
      ]) as Promise<Record<string, unknown>[]>,
    taxi: () =>
      publicRead("front.encashment", undefined, [
        {
          field: "serverRegisterTime",
          operation: "range",
          value: {
            // QR interprets these wall-clock hours literally despite the Z suffix.
            // Окно — весь рабочий день, как у чеков и кассовых отчётов: прежнее
            // «начало дня → 06:00» теряло расходы с 06:00 до начала следующего
            // дня, а при раннем начале дня считало их дважды.
            since: `${date}T${String(settings.day_start_hour).padStart(2, "0")}:00:00.000Z`,
            till: `${addDays(date, 1)}T${String(settings.day_start_hour).padStart(2, "0")}:00:00.000Z`,
          },
        },
      ]) as Promise<Record<string, unknown>[]>,
  };
}
