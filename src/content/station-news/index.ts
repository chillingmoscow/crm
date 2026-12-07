import whatsNew from "./2026-12-07-whats-new.ts";
import type { StationRelease } from "./types.ts";

/** Все обновления станции. Новый файл — строка импорта и строка здесь (проверяет index.test.mts). */
export const STATION_RELEASES: readonly StationRelease[] = [whatsNew];
