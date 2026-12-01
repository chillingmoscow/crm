import "server-only";
import {
  callQuickRestoBackOfficeData,
  quickRestoFetch,
} from "@/lib/integrations/quickresto/client";
import {
  getConnection,
  withBackOfficeSession,
  type QuickRestoConnection,
} from "@/app/(dashboard)/inventory/actions-shared";
import { decryptSecret } from "@/lib/integrations/crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { dayWindow, addDays } from "./time";
import type { SalesSettings } from "./types";
import { salesRead, SalesRateLimitError } from "./rate-limit";

export { getConnection };
export function salesSource(
  connection: QuickRestoConnection,
  settings: SalesSettings,
  date: string,
  snapshotAt?: string,
) {
  const window = dayWindow(date, settings.timezone, settings.day_start_hour);
  if (snapshotAt) window.end = Math.min(window.end, Date.parse(snapshotAt));
  const admin = asLooseDb(createAdminClient());
  let backOfficeLayer = connection.login;
  if (connection.backoffice_base_url) {
    const origin = new URL(connection.backoffice_base_url);
    if (
      origin.protocol !== "https:" ||
      !/^[-a-z0-9]+\.quickresto\.ru$/.test(origin.hostname)
    )
      throw new Error("Некорректный адрес бэк-офиса Quick Resto");
    backOfficeLayer = origin.hostname.split(".")[0];
  }
  const publicRead = async (
    module: string,
    id?: number,
    filters?: unknown[],
    options: { missingOk?: boolean } = {},
  ) => {
    const password = decryptSecret({
      encrypted: connection.password_encrypted,
      iv: connection.password_iv,
      tag: connection.password_tag,
    });
    const q = new URLSearchParams({ moduleName: module });
    if (id !== undefined) q.set("objectId", String(id));
    const response = await salesRead(settings.account_id, () =>
      quickRestoFetch(
        `https://${connection.login}.quickresto.ru/platform/online/api/${id === undefined ? "list" : "read"}?${q}`,
        {
          method: filters ? "POST" : "GET",
          cache: "no-store",
          signal: AbortSignal.timeout(20000),
          headers: {
            Authorization: `Basic ${Buffer.from(`${connection.login}:${password}`).toString("base64")}`,
            "Content-Type": "application/json",
          },
          body: filters ? JSON.stringify({ filters }) : undefined,
        },
      ),
    );
    if (response.status === 429) {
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
    );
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
