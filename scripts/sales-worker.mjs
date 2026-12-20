// Independent runner: no open browser is needed to complete queued shifts.
import { loadEnvFile } from "node:process";
try {
  loadEnvFile(".env.local");
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}
const origin = process.env.SALES_WORKER_ORIGIN ?? "http://localhost:3400";
if (!process.env.CRON_SECRET)
  throw new Error("Настройте CRON_SECRET в .env.local");
let stopping = false;
process.on("SIGINT", () => {
  stopping = true;
});
process.on("SIGTERM", () => {
  stopping = true;
});
console.log(`Обработчик смен запущен: ${origin}`);
while (!stopping) {
  let delay = 15000;
  try {
    const r = await fetch(new URL("/api/cron/sales-shifts", origin), {
      method: "POST",
      headers: { "x-cron-secret": process.env.CRON_SECRET },
      signal: AbortSignal.timeout(60000),
    });
    if (!r.ok) console.error(`Обработчик смен: HTTP ${r.status}`);
    else {
      const stats = await r.json();
      if (
        (stats.slices && !stats.failed) ||
        (stats.monthReports && !stats.monthReportErrors) ||
        (stats.additionalReports && !stats.additionalErrors) ||
        (stats.stockSlices && !stats.stockErrors) ||
        (stats.settlementSlices && !stats.settlementErrors) ||
        (stats.cashControlSlices && !stats.cashControlErrors) ||
        (stats.cashMovementSlices && !stats.cashMovementErrors) ||
        (stats.nativeFinanceSlices && !stats.nativeFinanceErrors) ||
        (stats.guestSlices && !stats.guestErrors) ||
        // Ручное «Обновить базу» гостей вне очереди — следующая часть сразу.
        (stats.guestManualSlices && !stats.guestManualErrors) ||
        ((stats.supplySlices || stats.supplyPending) && !stats.supplyErrors) ||
        // Тик сверки номенклатуры пропускает очереди — следующий сразу.
        stats.nomenclatureRuns ||
        (stats.dishPhotoRuns && !stats.dishPhotoErrors) ||
        (stats.guestQrRuns && !stats.guestQrErrors)
      )
        delay = 500;
      if (stats.slices || stats.queued)
        console.log(
          `Смены: поставлено ${stats.queued}, обработано частей ${stats.slices}, ошибок ${stats.failed}`,
        );
      if (stats.monthReports || stats.monthReportErrors)
        console.log(
          `Месячные отчёты: обработано ${stats.monthReports}, ошибок ${stats.monthReportErrors}`,
        );
      if (stats.additionalReports || stats.additionalErrors)
        console.log(
          `Допродажи: обработано ${stats.additionalReports}, ошибок ${stats.additionalErrors}`,
        );
      if (stats.stockSlices || stats.stockErrors)
        console.log(
          `Списания: обработано частей ${stats.stockSlices}, ошибок ${stats.stockErrors}`,
        );
      if (stats.settlementSlices || stats.settlementErrors)
        console.log(
          `Сверка поступлений: обработано частей ${stats.settlementSlices}, ошибок ${stats.settlementErrors}`,
        );
      if (stats.cashControlSlices || stats.cashControlErrors)
        console.log(
          `Контроль кассы: обработано частей ${stats.cashControlSlices}, ошибок ${stats.cashControlErrors}`,
        );
      if (stats.cashMovementSlices || stats.cashMovementErrors)
        console.log(
          `Инкассации и внесения: обработано частей ${stats.cashMovementSlices}, ошибок ${stats.cashMovementErrors}`,
        );
      if (stats.supplySlices || stats.supplyErrors)
        console.log(
          `Поставки: частей ${stats.supplySlices}, ошибок ${stats.supplyErrors}`,
        );
      if (stats.guestMetricsVenues || stats.guestMetricsErrors)
        console.log(
          `Статусы гостей: заведений ${stats.guestMetricsVenues}, гостей ${stats.guestMetricsGuests ?? 0}, ошибок ${stats.guestMetricsErrors}`,
        );
      if (stats.nomenclatureRuns || stats.nomenclatureErrors)
        console.log(
          `Номенклатура: сверок ${stats.nomenclatureRuns}, ошибок ${stats.nomenclatureErrors}`,
        );
      if (stats.dishPhotoRuns || stats.dishPhotoErrors)
        console.log(
          `Фото блюд: ходов ${stats.dishPhotoRuns}, скачано ${stats.dishPhotosDownloaded ?? 0}, ошибок ${stats.dishPhotoErrors}`,
        );
      if (stats.guestQrRuns || stats.guestQrErrors)
        console.log(
          `Статистика клиентов Quick Resto: ходов ${stats.guestQrRuns}, страниц накоплений ${stats.guestQrPages ?? 0}, дат регистрации ${stats.guestQrCards ?? 0}, без даты ${stats.guestQrUnknown ?? 0}, чеков со столом и временем ${stats.guestQrCheckTimes ?? 0}, чеков без данных ${stats.guestQrCheckTimesEmpty ?? 0}, привязок к резервам ${stats.guestQrCheckLinks ?? 0}, ошибок ${stats.guestQrErrors}`,
        );
      if (stats.guestSlices || stats.guestErrors)
        console.log(
          `Гости: частей ${stats.guestSlices}, ошибок ${stats.guestErrors}`,
        );
      if (stats.guestManualSlices || stats.guestManualErrors)
        console.log(
          `Гости (вне очереди): частей ${stats.guestManualSlices}, ошибок ${stats.guestManualErrors}`,
        );
      if (stats.nativeFinanceSlices || stats.nativeFinanceErrors)
        console.log(
          `Финансовые операции: обработано частей ${stats.nativeFinanceSlices}, ошибок ${stats.nativeFinanceErrors}`,
        );
    }
  } catch (e) {
    console.error(`Обработчик смен: ${e.cause?.code ?? e.name}`);
  }
  if (!stopping) await new Promise((resolve) => setTimeout(resolve, delay));
}
