import whatsNew from "./2026-12-07-whats-new.ts";
import cashSeating from "./2026-12-08-cash-seating.ts";
import paidTable from "./2026-12-08-paid-table.ts";
import hallFixes from "./2026-12-08-hall-fixes.ts";
import type { StationRelease } from "./types.ts";

/** Все обновления станции. Новый файл — строка импорта и строка здесь (проверяет index.test.mts). */
export const STATION_RELEASES: readonly StationRelease[] = [whatsNew, cashSeating, paidTable, hallFixes];
