import whatsNew from "./2026-12-07-whats-new.ts";
import cashSeating from "./2026-12-08-cash-seating.ts";
import cashAuto from "./2026-12-08-cash-auto.ts";
import hallFixes from "./2026-12-08-hall-fixes.ts";
import editSeated from "./2026-12-08-edit-seated.ts";
import cashTable from "./2026-12-08-cash-table.ts";
import seatGuests from "./2026-12-08-seat-guests.ts";
import cashGuests from "./2026-12-09-cash-guests.ts";
import saveTimeout from "./2026-12-09-save-timeout.ts";
import guestChecks from "./2026-12-08-guest-checks.ts";
import guestBot from "./2026-12-10-guest-bot.ts";
import touchFixes from "./2026-12-20-touch-fixes.ts";
import touchTips from "./2026-12-20-touch-tips.ts";
import hallSwapStatus from "./2026-12-20-hall-swap-status.ts";
import mergeRecords from "./2026-12-20-merge-records.ts";
import writeOff from "./2026-12-22-write-off.ts";
import cooking from "./2026-12-23-cooking.ts";
import actsSplit from "./2026-12-21-acts-split.ts";
import actForm from "./2026-12-21-act-form.ts";
import actSearch from "./2026-12-21-act-search.ts";
import processing from "./2026-12-22-processing.ts";
import namesVisible from "./2026-12-23-names-visible.ts";
import calmTimeline from "./2026-12-23-calm-timeline.ts";
import telegramReminder from "./2026-12-23-telegram-reminder.ts";
import supplies from "./2026-12-24-supplies.ts";
import type { StationRelease } from "./types.ts";

/** Все обновления станции. Новый файл — строка импорта и строка здесь (проверяет index.test.mts). */
export const STATION_RELEASES: readonly StationRelease[] = [whatsNew, cashSeating, hallFixes, cashAuto, guestChecks, editSeated, cashTable, seatGuests, cashGuests, saveTimeout, guestBot, touchFixes, touchTips, hallSwapStatus, mergeRecords, writeOff, cooking, actsSplit, actForm, actSearch, processing, namesVisible, calmTimeline, telegramReminder, supplies];
