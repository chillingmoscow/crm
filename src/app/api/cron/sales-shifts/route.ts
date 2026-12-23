import { timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { after, NextRequest, NextResponse } from "next/server";
import { runOneSlice, scheduleDueDays } from "@/lib/sales/sync";
import { scheduleHistoryDay } from "@/lib/sales/history-backfill-run";
import {
  scheduleAdditionalReports,
  processAdditionalReport,
} from "@/lib/sales/additional-sync";
import { scheduleUpsellDays, processUpsellDay } from "@/lib/sales/upsell-sync";
import {
  scheduleStatisticsReports,
  processStatisticsReport,
} from "@/lib/sales/statistics-sync";
import {
  scheduleStockWriteoffs,
  processStockWriteoff,
} from "@/lib/stock/writeoff-sync";
import {
  scheduleSettlements,
  processSettlement,
} from "@/lib/sales/settlement-sync";
import {
  scheduleCashControls,
  processCashControl,
} from "@/lib/sales/cash-control-sync";
import {
  scheduleCashMovements,
  processCashMovement,
} from "@/lib/sales/cash-movement-sync";
import {
  scheduleNativeFinance,
  processNativeFinance,
} from "@/lib/finance/native-sync";
import { scheduleGuestReads, processGuestRead, hasManualGuestRead } from "@/lib/guests/sync";
import { scheduleSupplies, processSupplyRead } from "@/lib/supplies/sync";
import { refreshDueGuestMetrics } from "@/lib/guests/metrics";
import { processDueBotSync } from "@/lib/guests/bot-sync";
import { processDueQuickRestoSync } from "@/lib/inventory/quickresto-sync";
import { processDishPhotos } from "@/lib/inventory/dish-photo-sync";
import { runStockActsStep } from "@/lib/stock/acts/runtime";
import { runAdeskMirrorStep } from "@/lib/integrations/adesk/sync";
import { runBankStatementsStep } from "@/lib/integrations/banks/sync";
import { processGuestQrStats } from "@/lib/guests/qr-stats";
import { runFirstOpenOrdersTick, runSecondOpenOrdersTick } from "@/lib/hall/open-orders-sync";
import type { OpenOrdersTotal } from "@/lib/hall/open-orders";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
/** Бюджет полосы тика: полосы с циклом и бюджетом (3–11) не начинают новую часть после
 * него. Тик ручного чтения гостей полосу не запускает (см. MANUAL_GUEST_BUDGET_MS). */
const LANE_BUDGET_MS = 25000;
/**
 * Открытые заказы Quick Resto для «Резервов» — шаг каждого тика, не полоса. Первый опрос идёт
 * параллельно остальной работе тика, и ответ тика его ждёт. Второй — через 30 с от начала тика,
 * уже после ответа (`after()`): ответ тика им не задерживается, иначе на проде `/api/cron/payroll`
 * (идёт следом в том же скрипте хоста под `flock`) стартовал бы на 30–50 с позже, а минута
 * с медленной кассой пропускалась бы. Срок обоих — 50 с от начала тика: второй опрос (с 12 с
 * ожидания ответа) кончается раньше первого опроса следующего минутного тика.
 */
const OPEN_ORDERS_DEADLINE_MS = 50000;
/**
 * Дольше этого (от начала тика) ответ тика первый опрос не ждёт: cron хоста
 * (`crm-module-workers`) бросает запрос на 55-й секунде.
 */
const OPEN_ORDERS_WAIT_MS = 53000;
/** Ручное «Обновить базу» гостей вне ротации: пока ручное задание живо, тик целиком отдан
 * ему — части чтения и сохранения идут подряд, новая не начинается после этого бюджета.
 * Полоса в таком тике не запускается и ротация не сдвигается (как после синка
 * номенклатуры), ни одна очередь не теряет свой ход — только ждёт тик-другой. На проде
 * тик раз в минуту (cron хоста), поэтому одна часть за тик растягивала чтение 2,5 тыс.
 * клиентов (≈13 частей) на четверть часа; так — 1–3 минуты. Последняя часть не
 * прерывается: обычно 2–5 с, запрос Quick Resto в ней ограничен 20 с, сохранение — 15 с;
 * 20 с бюджета + 20 с последней части + начало тика укладываются в 55 с, после которых
 * cron хоста (`crm-module-workers`) бросает запрос. */
const MANUAL_GUEST_BUDGET_MS = 20000;
export async function POST(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret)
    return NextResponse.json(
      { error: "Обработчик смен не настроен" },
      { status: 503 },
    );
  const expected = Buffer.from(secret),
    actual = Buffer.from(request.headers.get("x-cron-secret") ?? "");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
    return NextResponse.json({ error: "Нет доступа" }, { status: 401 });
  const tickStarted = Date.now();
  const openOrdersDeadline = tickStarted + OPEN_ORDERS_DEADLINE_MS;
  // Первый опрос открытых заказов не ждёт очередь смен и сам не бросает; ответ тика — после него.
  const openOrdersRun = runFirstOpenOrdersTick({ tickStarted, deadline: openOrdersDeadline }).catch((error) => {
    console.error("[hall-open-orders] опрос открытых заказов:", error instanceof Error ? error.message : error);
    return { polls: 0, changed: 0, errors: 1, failure: "список аккаунтов" } as OpenOrdersTotal;
  });
  // Второй опрос — после ответа тика: ответ его не ждёт (см. OPEN_ORDERS_DEADLINE_MS).
  after(async () => {
    await openOrdersRun;
    await runSecondOpenOrdersTick({ tickStarted, deadline: openOrdersDeadline }).catch((error) => {
      console.error("[hall-open-orders] второй опрос открытых заказов:", error instanceof Error ? error.message : error);
    });
  });
  // Ответ тика ждёт первый опрос не дольше 53 с от начала: cron хоста бросает запрос на 55-й секунде.
  let openOrdersTimer: ReturnType<typeof setTimeout> | undefined;
  const openOrders = Promise.race([
    openOrdersRun,
    new Promise<OpenOrdersTotal>((resolve) => {
      openOrdersTimer = setTimeout(() => {
        console.error("[hall-open-orders] опрос открытых заказов не уложился в тик");
        resolve({ polls: 0, changed: 0, errors: 1, failure: "тик не дождался опроса" });
      }, Math.max(0, tickStarted + OPEN_ORDERS_WAIT_MS - Date.now()));
    }),
  ]).finally(() => clearTimeout(openOrdersTimer));
  try {
    const queued = await scheduleDueDays();
    // История продаж для прогноза плана: по дню, только когда очередь пуста.
    try {
      await scheduleHistoryDay();
    } catch (error) {
      console.error("[sales-history] догрузка истории:", error instanceof Error ? error.message : error);
    }
    // «Резервы»: за час до начала рабочего дня забытые столы закрываются сами (миграция
    // 453). Один короткий запрос без внешних систем, не полоса: повтор ничего не меняет.
    let hallAutoclosed = 0,
      hallAutocloseErrors = 0;
    try {
      const r = await asLooseDb(createAdminClient()).rpc("crm_hall_autoclose");
      if (r.error) throw new Error(r.error.message);
      hallAutoclosed = Number((r.data as { closed?: number } | null)?.closed ?? 0);
    } catch (error) {
      hallAutocloseErrors++;
      console.error("[hall-autoclose] автозакрытие столов:", error instanceof Error ? error.message : error);
    }
    // «Резервы»: забытые «ждём» прошедших дней разбираются по чекам кассы (миграция 504).
    let hallForgotten: unknown = null,
      hallForgottenErrors = 0;
    try {
      const r = await asLooseDb(createAdminClient()).rpc("crm_hall_resolve_forgotten");
      if (r.error) throw new Error(r.error.message);
      hallForgotten = r.data;
      // Сбой одного дня база не бросает, а считает: остальные дни разобраны.
      hallForgottenErrors += Number((r.data as { errors?: number } | null)?.errors ?? 0);
    } catch (error) {
      hallForgottenErrors++;
      console.error("[hall-forgotten] разбор забытых резервов:", error instanceof Error ? error.message : error);
    }
    let slices = 0,
      failed = 0,
      monthReports = 0,
      monthReportErrors = 0,
      additionalReports = 0,
      additionalErrors = 0,
      stockSlices = 0,
      stockErrors = 0,
      settlementSlices = 0,
      settlementErrors = 0,
      cashControlSlices = 0,
      cashControlErrors = 0,
      cashMovementSlices = 0,
      cashMovementErrors = 0,
      nativeFinanceSlices = 0,
      nativeFinanceErrors = 0,
      guestSlices = 0,
      guestErrors = 0,
      guestManualSlices = 0,
      guestManualErrors = 0,
      supplySlices = 0,
      supplyErrors = 0,
      supplyPending = 0,
      guestMetricsVenues = 0,
      guestMetricsGuests = 0,
      guestMetricsErrors = 0,
      nomenclatureRuns = 0,
      nomenclatureErrors = 0,
      dishPhotoRuns = 0,
      dishPhotoErrors = 0,
      dishPhotosDownloaded = 0,
      guestQrRuns = 0,
      guestQrErrors = 0,
      guestQrPages = 0,
      guestQrCards = 0,
      guestQrUnknown = 0,
      guestQrCheckTimes = 0,
      guestQrCheckTimesEmpty = 0,
      guestQrCheckLinks = 0;
    try {
      await scheduleStatisticsReports();
    } catch {
      monthReportErrors++;
    }
    try {
      await scheduleAdditionalReports();
    } catch {
      additionalErrors++;
    }
    try {
      await scheduleUpsellDays();
    } catch {
      additionalErrors++;
    }
    try {
      await scheduleStockWriteoffs();
    } catch {
      stockErrors++;
    }
    try {
      await scheduleSettlements();
    } catch {
      settlementErrors++;
    }
    try {
      await scheduleCashControls();
    } catch {
      cashControlErrors++;
    }
    try {
      await scheduleCashMovements();
    } catch {
      cashMovementErrors++;
    }
    try {
      await scheduleNativeFinance();
    } catch {
      nativeFinanceErrors++;
    }
    try {
      await scheduleGuestReads();
    } catch {
      guestErrors++;
    }
    try {
      supplyPending = await scheduleSupplies();
    } catch {
      supplyErrors++;
    }
    // Суточный пересчёт статусов гостей: только база, без Quick Resto, одно заведение
    // за тик; полосу и ротацию не занимает.
    {
      const r = await refreshDueGuestMetrics();
      guestMetricsVenues += r.venues;
      guestMetricsGuests += r.guests;
      if (r.error) guestMetricsErrors++;
    }
    // The full Quick Resto sync (nomenclature, stores, open inventory acts —
    // the same as the «Синхронизировать» button) runs once per account every
    // few hours (see NOMENCLATURE_SYNC_INTERVAL_MS). A tick that ran it is its provider
    // workload: the lanes below wait for the next tick, and the rotation is
    // not advanced, so no queue loses its turn.
    let nomenclatureBusy = false;
    try {
      const r = await processDueQuickRestoSync();
      if (!r.idle) {
        nomenclatureBusy = true;
        nomenclatureRuns++;
        if (r.error) nomenclatureErrors++;
      }
    } catch (error) {
      nomenclatureErrors++;
      console.error(
        "[quickresto-sync] выбор подключения:",
        error instanceof Error ? error.message : error,
      );
    }
    // Акты списания из Sheerly (src/lib/stock/acts): досылка черновиков в Quick Resto, сверка
    // статусов (провели или удалили прямо в Quick Resto) и уборка черновиков удалённых актов.
    // Шаг, не полоса: ротацию не занимает и идёт после ответа тика (`after()`, как гости из
    // бота) — ни ответ, ни бюджет полосы он не задерживает. Бюджет — 20 с от начала самого
    // шага (STOCK_ACTS_STEP_BUDGET_MS): ответ тика бывает почти в минуту, и срок от начала
    // тика оставлял бы шагу ноль. Наложение на следующий тик безопасно — операции над одним
    // актом идут по очереди. Сбой пишется в лог и тик не роняет.
    after(async () => {
      try {
        const r = await runStockActsStep();
        if (r.checked + r.posted + r.unposted + r.deleted + r.sent + r.sendFailed + r.removed + r.errors + r.venueErrors > 0)
          console.log(
            `[stock-acts] заведений ${r.venues}, проверено ${r.checked}, проведено в Quick Resto ${r.posted}, отмена проведения в Quick Resto ${r.unposted}, удалено ${r.deleted}, отправлено ${r.sent}, не отправлено ${r.sendFailed}, черновиков убрано ${r.removed}, сбоев ${r.errors + r.venueErrors}, отложено ${r.deferred}`,
          );
      } catch (error) {
        console.error("[stock-acts] шаг сверки актов:", error instanceof Error ? error.message : error);
      }
    });
    // Выписки банков (src/lib/integrations/banks/sync.ts): к Quick Resto отношения не имеют,
    // поэтому шаг, а не полоса. После ответа тика, 20 с от своего начала; наложение на
    // следующий тик закрывает захват подключения в базе. Операции учёта шаг не меняет.
    after(async () => {
      try {
        const r = await runBankStatementsStep();
        if (r.days + r.errors > 0)
          console.log(`[bank-statements] дней ${r.days}, операций ${r.operations}, сбоев ${r.errors}`);
      } catch (error) {
        console.error("[bank-statements] шаг загрузки:", error instanceof Error ? error.message : error);
      }
    });
    // Копия Adesk (src/lib/integrations/adesk/sync.ts): только чтение, до 20 с истории за тик плюс
    // сверка. Наложение закрывает захват в базе. Операции учёта шаг не меняет.
    after(async () => {
      try {
        const r = await runAdeskMirrorStep();
        if (r.error) console.error("[adesk] чтение не удалось:", r.error);
        else if (r.done === false || r.changed || r.matched === false)
          console.log(`[adesk] изменений ${r.changed ?? 0}, ${r.done ? (r.matched === false ? "остатки не сошлись" : r.matched ? "остатки сошлись" : "остатки менялись, сверим позже") : "история ещё читается"}`);
      } catch (error) {
        console.error("[adesk] шаг чтения:", error instanceof Error ? error.message : error);
      }
    });
    // «Обновить базу» гостей, нажатое владельцем, — вне ротации полос: пока ручное задание
    // живо, тик отдан ему (части подряд до MANUAL_GUEST_BUDGET_MS), полоса ждёт следующего
    // тика, ротация не сдвигается. Пока синк номенклатуры занимает тик, ручное чтение ждёт.
    let manualBusy = false;
    if (!nomenclatureBusy) {
      const manualStarted = Date.now();
      try {
        if (await hasManualGuestRead()) {
          while (
            Date.now() - manualStarted < MANUAL_GUEST_BUDGET_MS &&
            guestManualSlices < 100
          ) {
            const r = await processGuestRead({ manual: true });
            if (r.idle) break;
            guestManualSlices++;
            if (r.error) {
              guestManualErrors++;
              break;
            }
          }
        }
      } catch (error) {
        guestManualErrors++;
        console.error(
          "[guest-read] ручное чтение гостей:",
          error instanceof Error ? error.message : error,
        );
      }
      manualBusy = guestManualSlices > 0 || guestManualErrors > 0;
    }
    // Гости из Telegram-бота: одно подключение за тик (самое просроченное, раз в 5 минут),
    // порции не дольше 20 с (src/lib/guests/bot-sync.ts). Шаг, не полоса: ротацию не
    // занимает; в тике синка номенклатуры и ручного чтения гостей ждёт следующего. Идёт
    // после ответа тика (`after()`, как второй опрос заказов): ни ответ, ни бюджет полосы
    // он не задерживает; наложение на следующий тик закрывает захват подключения.
    if (!nomenclatureBusy && !manualBusy) {
      after(async () => {
        try {
          const r = await processDueBotSync();
          if (r)
            console.log(
              `[guest-bot] проход: порций ${r.pages}, новых ${r.created}, связано ${r.linked}, обновлено ${r.updated}, сбой ${r.failure ?? "нет"}`,
            );
        } catch {
          console.error("[guest-bot] шаг синхронизации: db");
        }
      });
    }
    // Give each queue its scheduled turn, with at most one active provider
    // workload per tick. Shifts can use a turn whose assigned queue is idle.
    let lane = -1;
    if (!nomenclatureBusy && !manualBusy) {
      const rotation = await asLooseDb(createAdminClient()).rpc(
        "sales_next_worker_lane",
      );
      if (
        rotation.error ||
        !Number.isInteger(rotation.data) ||
        Number(rotation.data) < 0 ||
        Number(rotation.data) > 11
      )
        throw new Error("Не удалось выбрать очередь");
      lane = Number(rotation.data);
    }
    const started = Date.now();
    if (lane === 11) {
      // Статистика клиентов Quick Resto: накопления (чеки) и даты регистрации,
      // один ход на бюджет тика (src/lib/guests/qr-stats.ts).
      try {
        const r = await processGuestQrStats({ budgetMs: LANE_BUDGET_MS });
        if (!r.idle) {
          guestQrRuns++;
          guestQrPages += r.pages;
          guestQrCards += r.dated;
          guestQrUnknown += r.unknown;
          guestQrCheckTimes += r.checkTimes;
          guestQrCheckTimesEmpty += r.checkTimesEmpty;
          guestQrCheckLinks += r.checkLinks;
          if (r.error) guestQrErrors++;
        }
      } catch (error) {
        guestQrErrors++;
        console.error(
          "[guest-qr-stats] ход очереди:",
          error instanceof Error ? error.message : error,
        );
      }
    } else if (lane === 10) {
      // Фото блюд из Quick Resto: один ход на бюджет тика (dish-photo-sync.ts).
      try {
        const r = await processDishPhotos({ deadlineMs: LANE_BUDGET_MS });
        if (!r.idle) {
          dishPhotoRuns++;
          dishPhotosDownloaded += r.downloaded;
          if (r.error) dishPhotoErrors++;
        }
      } catch (error) {
        dishPhotoErrors++;
        console.error(
          "[dish-photos] ход очереди:",
          error instanceof Error ? error.message : error,
        );
      }
    } else if (lane === 9) {
      while (Date.now() - started < LANE_BUDGET_MS && supplySlices < 100) {
        try {
          const r = await processSupplyRead();
          if (r.idle) break;
          supplySlices++;
          if (r.error) {
            supplyErrors++;
            break;
          }
        } catch {
          supplyErrors++;
          break;
        }
      }
    } else if (lane === 8) {
      while (Date.now() - started < LANE_BUDGET_MS && guestSlices < 100) {
        try {
          const r = await processGuestRead();
          if (r.idle) break;
          guestSlices++;
          if (r.error) {
            guestErrors++;
            break;
          }
        } catch {
          guestErrors++;
          break;
        }
      }
    } else if (lane === 7) {
      while (Date.now() - started < LANE_BUDGET_MS && nativeFinanceSlices < 100) {
        try {
          const r = await processNativeFinance();
          if (r.idle) break;
          nativeFinanceSlices++;
          if (r.error) {
            nativeFinanceErrors++;
            break;
          }
        } catch {
          nativeFinanceErrors++;
          break;
        }
      }
    } else if (lane === 6) {
      while (Date.now() - started < LANE_BUDGET_MS && cashMovementSlices < 100) {
        try {
          const r = await processCashMovement();
          if (r.idle) break;
          cashMovementSlices++;
          if (r.error) {
            cashMovementErrors++;
            break;
          }
        } catch {
          cashMovementErrors++;
          break;
        }
      }
    } else if (lane === 5) {
      while (Date.now() - started < LANE_BUDGET_MS && cashControlSlices < 100) {
        try {
          const r = await processCashControl();
          if (r.idle) break;
          cashControlSlices++;
          if (r.error) {
            cashControlErrors++;
            break;
          }
        } catch {
          cashControlErrors++;
          break;
        }
      }
    } else if (lane === 4) {
      while (Date.now() - started < LANE_BUDGET_MS && settlementSlices < 100) {
        try {
          const r = await processSettlement();
          if (r.idle) break;
          settlementSlices++;
          if (r.error) {
            settlementErrors++;
            break;
          }
        } catch {
          settlementErrors++;
          break;
        }
      }
    } else if (lane === 3) {
      // Списания: акты месяца подряд. По одному акту за ход (раз в 12 тиков) месяц
      // обновлялся почти сутки, а журнал всё это время показывал прежние суммы.
      while (Date.now() - started < LANE_BUDGET_MS && stockSlices < 100) {
        try {
          const r = await processStockWriteoff();
          if (r.idle) break;
          stockSlices++;
          if (r.error) {
            stockErrors++;
            break;
          }
        } catch {
          stockErrors++;
          break;
        }
      }
    } else if (lane === 2) {
      try {
        const r = await processAdditionalReport();
        if (!r.idle) additionalReports++;
        if (r.error) additionalErrors++;
      } catch {
        additionalErrors++;
      }
      // Несколько дней за проход: открытый день встаёт в очередь с каждой
      // загрузкой чеков (~15 мин) по каждому подразделению, и по одному дню
      // за проход очередь не успевала до закрытых дней.
      for (let i = 0; i < 6 && Date.now() - started < LANE_BUDGET_MS; i++) {
        try {
          const r = await processUpsellDay();
          if (r.idle) break;
          additionalReports++;
          if (r.error) {
            additionalErrors++;
            break;
          }
        } catch {
          additionalErrors++;
          break;
        }
      }
    } else if (lane === 1) {
      try {
        const r = await processStatisticsReport();
        if (!r.idle) monthReports++;
        if (r.error) monthReportErrors++;
      } catch {
        monthReportErrors++;
      }
    }
    const otherWork = [
      monthReports, monthReportErrors,
      additionalReports, additionalErrors,
      stockSlices, stockErrors,
      settlementSlices, settlementErrors,
      cashControlSlices, cashControlErrors,
      cashMovementSlices, cashMovementErrors,
      nativeFinanceSlices, nativeFinanceErrors,
      guestSlices, guestErrors,
      supplySlices, supplyErrors,
      dishPhotoRuns, dishPhotoErrors,
      guestQrRuns, guestQrErrors,
    ].some(Boolean);
    if (!nomenclatureBusy && !manualBusy && (lane === 0 || !otherWork)) {
      while (Date.now() - started < LANE_BUDGET_MS && slices < 100) {
        const r = await runOneSlice();
        if (r.idle) break;
        slices++;
        if (r.error) {
          failed++;
          break;
        }
      }
    }
    const orders = await openOrders;
    return NextResponse.json({
      queued,
      hallAutoclosed,
      openOrdersPolls: orders.polls,
      openOrdersChanged: orders.changed,
      openOrdersErrors: orders.errors,
      openOrdersFailure: orders.failure,
      hallAutocloseErrors,
      hallForgotten,
      hallForgottenErrors,
      slices,
      failed,
      monthReports,
      monthReportErrors,
      additionalReports,
      additionalErrors,
      stockSlices,
      stockErrors,
      settlementSlices,
      settlementErrors,
      cashControlSlices,
      cashControlErrors,
      cashMovementSlices,
      cashMovementErrors,
      nativeFinanceSlices,
      nativeFinanceErrors,
      guestSlices,
      guestErrors,
      guestManualSlices,
      guestManualErrors,
      supplySlices,
      supplyErrors,
      supplyPending,
      guestMetricsVenues,
      guestMetricsGuests,
      guestMetricsErrors,
      nomenclatureRuns,
      nomenclatureErrors,
      dishPhotoRuns,
      dishPhotoErrors,
      dishPhotosDownloaded,
      guestQrRuns,
      guestQrErrors,
      guestQrPages,
      guestQrCards,
      guestQrUnknown,
      guestQrCheckTimes,
      guestQrCheckTimesEmpty,
      guestQrCheckLinks,
    });
  } catch {
    // Опрос заказов дорабатывает и при сбое очереди: процесс не бросает его на полпути.
    await openOrders;
    return NextResponse.json(
      { error: "Не удалось обработать очередь смен" },
      { status: 500 },
    );
  }
}
