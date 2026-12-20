"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { clearStationPages } from "../workstation/station-sw.ts";
import {
  adoptOwner, clearDraft, markDraftsForRestore, ownerKey, readDraft, takeRestoreMarks, writeDraft,
} from "./drafts.ts";
import { classifyActionFailure, RELOADING_TEXT, STALE_BLOCKED_TEXT } from "./failure.ts";
import { unloadGuardActive } from "./unload-guard.ts";
import {
  canAutoReload, compareBuild, mayReloadNow, newBuildReaction, reloadAlreadyTried, versionCheckDue, VERSION_TICK_MS,
} from "./version-watch.ts";

/**
 * Безопасная выкатка на стороне браузера (Павел, 01.12.2026): во время деплоя
 * ничего не теряется и не задваивается, а обычных пользователей страница сама
 * не перезагружает.
 *
 * - Версия сборки страницы — `NEXT_PUBLIC_BUILD_ID` (next.config: непрозрачный
 *   хэш коммита); сервера — `/api/version`. Наблюдатель (`startVersionWatch`,
 *   `DeploymentSkewListener` в корневом layout) сверяет их раз в минуту, пока
 *   вкладка видна.
 * - Новая сборка без ошибки: станция обновляется сама, когда не открыта ни
 *   одна форма или окно, нет несохранённого и человек не печатает
 *   (`canAutoReload`); обычный пользователь видит тихую плашку «Вышла новая
 *   версия» с кнопкой «Обновить» (`showUpdateBanner`) и решает сам.
 * - Сбой действия (`reportActionFailure`): «старая страница» (действие точно
 *   не выполнялось) — перезагрузка на новую версию с черновиками, у всех;
 *   обрыв сети — ошибка в форме сразу, версия проверяется в фоне (дальше — по
 *   правилам выше). Повтор с тем же ключом запроса база узнает.
 * - Перезагрузка (`reloadForNewBuild`) не начинается, пока страница защищена
 *   от ухода (`beforeunload`: несохранённое) — тогда плашка, а «Обновить» в
 *   ней — решение человека. Перед перезагрузкой отмечаются черновики открытых
 *   форм (`useDeployDraft`); браузер отменил уход — флаг снимается
 *   (`armReloadReset`), черновики работают дальше.
 * - Черновики — только того, кто вошёл, в его заведении (`setDeployIdentity`
 *   из dashboard-layout): смена человека, заведения или выход стирают их.
 */

export const CURRENT_BUILD: string | null = process.env.NEXT_PUBLIC_BUILD_ID ?? null;
const ENABLED = process.env.NODE_ENV === "production" && !!CURRENT_BUILD;
const VERSION_TIMEOUT_MS = 5_000;
const RELOAD_GUARD_KEY = "sheerly:deploy-skew-reload";
const RELOAD_GUARD_MS = 15_000;
const TRIED_KEY = "sheerly:deploy-reload-tried";
/** Перезагрузка не случилась (браузер спросил «Покинуть сайт?», человек остался) — через столько снять флаг. */
const RELOAD_RESET_MS = 10_000;
const BANNER_ID = "app-new-version";

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

// ── Кто вошёл ────────────────────────────────────────────────────────────

/** Кто вошёл, в каком заведении и станция ли это. */
export type DeployIdentity = { userId: string; venueId: string | null; station: boolean };

let identity: DeployIdentity | null = null;
let owner: string | null = null;

/**
 * Вкладка теперь у этого человека (dashboard-layout, на каждый рендер). Другой
 * человек, заведение или вход станции — черновики и отметки прошлого стираются:
 * ключ запроса из чужого черновика не уйдёт в базу от другого имени.
 */
export function setDeployIdentity(next: DeployIdentity | null): void {
  if (typeof window === "undefined") return;
  identity = next;
  const key = next ? ownerKey(next) : null;
  if (key === owner) return;
  owner = key;
  restored = null;
  const s = storage();
  if (s) adoptOwner(s, key);
}

/** Выход, «Завершить работу» на станции: стереть все черновики и отметки вкладки. */
export function clearDeployDrafts(): void {
  const s = storage();
  if (s) adoptOwner(s, null);
  owner = null;
  restored = new Map();
}

function isStation(): boolean {
  return identity?.station === true;
}

// ── Версия сборки ────────────────────────────────────────────────────────

/** Сборка на сервере сейчас (непрозрачный токен) или `null` (нет ответа). */
export async function fetchServerBuild(): Promise<string | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), VERSION_TIMEOUT_MS);
  try {
    const res = await fetch(`/api/version?t=${Date.now()}`, { cache: "no-store", signal: ctrl.signal });
    if (!res.ok) return null;
    const body = (await res.json()) as { build?: unknown };
    return typeof body.build === "string" ? body.build : null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

let serverBuild: string | null = null;
let newBuildSeen = false;
let reloading = false;
let bannerShownFor: string | null = null;
const newBuildListeners = new Set<() => void>();

/**
 * Тихая плашка «Вышла новая версия» с кнопкой «Обновить» — один раз на сборку.
 * Перезагрузка по кнопке — решение человека: черновики открытых форм
 * сохраняются, при несохранённом браузер сам спросит «Покинуть сайт?».
 */
export function showUpdateBanner(): void {
  if (typeof window === "undefined") return;
  const key = serverBuild ?? "stale";
  if (bannerShownFor === key) return;
  bannerShownFor = key;
  toast("Вышла новая версия", {
    id: BANNER_ID,
    duration: Infinity,
    action: { label: "Обновить", onClick: () => void reloadForNewBuild("user") },
  });
}

function announceNewBuild(): void {
  newBuildSeen = true;
  if (newBuildReaction(isStation()) === "banner") showUpdateBanner();
  for (const l of newBuildListeners) l();
}

/**
 * Браузер отменил перезагрузку (человек нажал «Остаться» в «Покинуть сайт?»)
 * — снять флаг: черновики закрытых форм снова стираются, `deploySafe` и
 * наблюдатель работают как обычно. Признаки: страница вернулась из кэша
 * истории, человек снова нажимает и печатает, или прошло 10 с.
 */
function armReloadReset(): void {
  const startedAt = Date.now();
  const reset = () => {
    window.clearTimeout(timer);
    window.removeEventListener("pageshow", onShow);
    window.removeEventListener("pointerdown", onInput, true);
    window.removeEventListener("keydown", onInput, true);
    document.removeEventListener("visibilitychange", onVisible);
    reloading = false;
  };
  const onShow = (e: PageTransitionEvent) => {
    if (e.persisted) reset();
  };
  const onInput = () => {
    if (Date.now() - startedAt > 1_000) reset();
  };
  const onVisible = () => {
    if (document.visibilityState === "visible" && Date.now() - startedAt > 1_000) reset();
  };
  const timer = window.setTimeout(reset, RELOAD_RESET_MS);
  window.addEventListener("pageshow", onShow);
  window.addEventListener("pointerdown", onInput, true);
  window.addEventListener("keydown", onInput, true);
  document.addEventListener("visibilitychange", onVisible);
}

/**
 * Перезагрузить страницу на новую версию, сохранив черновики открытых форм.
 * `stale` — действие упало на старой странице, `auto` — станция сама, `user` —
 * кнопка «Обновить». Без кнопки — не при защите от ухода и не чаще раза в 15 с
 * (иначе повторяющаяся ошибка зациклила бы перезагрузку). Возвращает true,
 * если перезагрузка началась.
 */
export function reloadForNewBuild(reason: "stale" | "auto" | "user" = "stale"): boolean {
  if (typeof window === "undefined") return false;
  if (reloading) return true;
  if (!mayReloadNow(reason, unloadGuardActive())) return false;
  const s = storage();
  if (reason !== "user") {
    const last = Number(s?.getItem(RELOAD_GUARD_KEY) ?? 0);
    if (Date.now() - last < RELOAD_GUARD_MS) return false;
  }
  reloading = true;
  try {
    s?.setItem(RELOAD_GUARD_KEY, String(Date.now()));
    if (serverBuild && CURRENT_BUILD) s?.setItem(TRIED_KEY, JSON.stringify({ from: CURRENT_BUILD, to: serverBuild, at: Date.now() }));
  } catch {
    /* хранилище недоступно — перезагрузка всё равно нужна */
  }
  markOpenDrafts();
  armReloadReset();
  // Станция: страницы прошлой сборки в кэше service worker больше не нужны.
  const cleared = isStation() ? clearStationPages() : Promise.resolve();
  void Promise.race([cleared, new Promise((r) => setTimeout(r, 300))]).finally(() => {
    window.location.reload();
  });
  return true;
}

/**
 * Страница точно от прошлой сборки (сервер не знает её действие, не грузится
 * файл сборки): перезагрузиться с черновиками; нельзя (несохранённое на
 * странице) — плашка «Вышла новая версия». Возвращает true, если перезагрузка началась.
 */
export function handleStaleBuild(): boolean {
  if (typeof window === "undefined") return false;
  newBuildSeen = true;
  if (reloadForNewBuild("stale")) return true;
  showUpdateBanner();
  return false;
}

function noteServerBuild(build: string | null): "same" | "new" | "unknown" {
  const verdict = compareBuild(CURRENT_BUILD, build);
  if (build) serverBuild = build;
  if (verdict === "new") announceNewBuild();
  return verdict;
}

let lastCheckAt = 0;
let checking: Promise<"same" | "new" | "unknown"> | null = null;

/** Спросить сервер о версии (одновременные вызовы — один запрос). */
export function checkServerBuild(): Promise<"same" | "new" | "unknown"> {
  if (!ENABLED) return Promise.resolve("unknown");
  if (checking) return checking;
  lastCheckAt = Date.now();
  checking = fetchServerBuild()
    .then(noteServerBuild)
    .finally(() => {
      checking = null;
    });
  return checking;
}

/**
 * Серверное действие не прошло. «Старая страница» — перезагрузка на новую
 * версию (или плашка, если на странице несохранённое). Обрыв сети — ошибка
 * остаётся в форме сразу, версия проверяется в фоне: новая сборка — по
 * обычным правилам (станция сама, остальные — плашка). Возвращает true, если
 * страница перезагружается.
 */
export async function reportActionFailure(error: unknown): Promise<boolean> {
  const kind = classifyActionFailure(error);
  if (!kind || typeof window === "undefined") return false;
  if (kind === "stale") return handleStaleBuild();
  void checkServerBuild();
  return false;
}

/**
 * Обёртка серверного действия для пишущих форм: «старая страница» ведёт к
 * перезагрузке с черновиком, а форма показывает «Приложение обновилось…»
 * вместо технической ошибки; перезагрузить нельзя — «Вышла новая версия…
 * нажмите «Обновить»». Остальные ошибки (и обрыв сети) проходят как есть.
 */
export function deploySafe<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return async (...args: A) => {
    try {
      return await fn(...args);
    } catch (e) {
      if (await reportActionFailure(e)) throw new Error(RELOADING_TEXT);
      if (classifyActionFailure(e) === "stale") throw new Error(STALE_BLOCKED_TEXT);
      throw e;
    }
  };
}

// ── Открытые формы и черновики ───────────────────────────────────────────

let openForms = 0;
const openFormNames = new Map<string, number>();
const openFormListeners = new Set<() => void>();

/** Отметить черновики открытых сейчас форм для восстановления после перезагрузки. */
export function markOpenDrafts(): void {
  const s = storage();
  if (s) markDraftsForRestore(s, Date.now(), [...openFormNames.keys()]);
}

function path(): string {
  return typeof window === "undefined" ? "" : window.location.pathname;
}

let restored: Map<string, unknown> | null = null;
function restoredDrafts(): Map<string, unknown> {
  if (restored) return restored;
  const s = storage();
  // Пока неизвестно, кто вошёл, отметки не трогаем: их заберёт страница после входа.
  if (!s || owner === null) return new Map();
  restored = takeRestoreMarks(s, path(), Date.now(), owner);
  return restored;
}

/** Черновик формы, сохранённый перед обновлением (не забирает его). Только в браузере после гидратации. */
export function peekRestoredDraft<T>(form: string): T | null {
  if (typeof window === "undefined") return null;
  return (restoredDrafts().get(form) as T | undefined) ?? null;
}

/** Забрать черновик формы, сохранённый перед обновлением (второй раз — null). */
export function takeRestoredDraft<T>(form: string): T | null {
  if (typeof window === "undefined") return null;
  const map = restoredDrafts();
  const v = map.get(form) as T | undefined;
  map.delete(form);
  return v ?? null;
}

/**
 * Черновик открытой формы: пока `open`, данные формы лежат в sessionStorage
 * (переживают перезагрузку при выкатке), форма считается открытой (страница
 * сама не обновится). Закрыли — черновик стёрт.
 */
export function useDeployDraft(form: string, open: boolean, data: unknown): void {
  const json = open ? JSON.stringify(data ?? null) : null;
  useEffect(() => {
    if (!open) return;
    openForms += 1;
    openFormNames.set(form, (openFormNames.get(form) ?? 0) + 1);
    return () => {
      openForms -= 1;
      const n = (openFormNames.get(form) ?? 1) - 1;
      if (n > 0) openFormNames.set(form, n);
      else openFormNames.delete(form);
      // Перезагрузка страницы эффекты не снимает — стираем только при настоящем закрытии.
      const s = storage();
      if (s && !reloading) clearDraft(s, form);
      for (const l of openFormListeners) l();
    };
  }, [form, open]);
  useEffect(() => {
    if (json === null) return;
    const s = storage();
    if (s && owner !== null) writeDraft(s, form, path(), JSON.parse(json), Date.now(), owner);
  }, [form, json]);
}

/**
 * Черновик формы после обновления — один раз после гидратации: `[черновик, сбросить]`.
 * Пока плашка нужна, держите черновик; закрыли форму — `сбросить`.
 */
export function useRestoredDraft<T>(form: string): [T | null, () => void] {
  const [draft, setDraft] = useState<T | null>(null);
  const taken = useRef(false);
  useEffect(() => {
    if (taken.current) return;
    taken.current = true;
    const d = takeRestoredDraft<T>(form);
    if (d !== null) setDraft(d);
  }, [form]);
  const drop = useCallback(() => setDraft(null), []);
  return [draft, drop];
}

/** Сколько живёт ввод, оставленный в закрытой форме. */
const KEPT_DRAFT_MAX_AGE_MS = 24 * 60 * 60_000;

/**
 * Ввод, который переживает закрытие формы, а не только выкатку (акт списания: закрыл окно —
 * открыл снова, всё на месте). Тот же владелец, что у черновиков выкатки: смена человека,
 * заведения или выход его стирают. `null` — стереть. Имя — не то же, что у `useDeployDraft`.
 */
export function keepDraft(form: string, data: unknown): void {
  const s = storage();
  if (!s || owner === null) return;
  if (data === null) clearDraft(s, form);
  else writeDraft(s, form, path(), data, Date.now(), owner);
}

/** Ввод, оставленный в закрытой форме этим человеком (не старше суток), или null. */
export function readKeptDraft<T>(form: string): T | null {
  const s = storage();
  if (!s) return null;
  return (readDraft(s, form, owner, Date.now(), KEPT_DRAFT_MAX_AGE_MS) as T | null) ?? null;
}

// ── Наблюдатель версии ───────────────────────────────────────────────────

function dialogOpen(): boolean {
  return !!document.querySelector(
    '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]',
  );
}

function editing(): boolean {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
}

function readTried(): { from: string; to: string; at?: number } | null {
  try {
    const raw = storage()?.getItem(TRIED_KEY);
    return raw ? (JSON.parse(raw) as { from: string; to: string; at?: number }) : null;
  } catch {
    return null;
  }
}

/** Запустить наблюдение за версией (один раз на вкладку). Возвращает остановку. */
export function startVersionWatch(): () => void {
  if (!ENABLED || typeof window === "undefined") return () => {};
  let lastInputAt = Date.now();
  const onInput = () => {
    lastInputAt = Date.now();
  };
  const tryAutoReload = () => {
    if (!newBuildSeen || reloading || !isStation()) return;
    const now = Date.now();
    if (reloadAlreadyTried(readTried(), CURRENT_BUILD, serverBuild, now)) return;
    if (!canAutoReload({
      station: isStation(), openForms, dialogOpen: dialogOpen(), editing: editing(),
      unloadGuard: unloadGuardActive(), lastInputAt, now,
    })) return;
    reloadForNewBuild("auto");
  };
  const tick = () => {
    const visible = document.visibilityState === "visible";
    if (versionCheckDue({ visible, inFlight: checking !== null, lastCheckAt, now: Date.now() })) {
      void checkServerBuild();
    } else {
      tryAutoReload();
    }
  };
  const onVisible = () => {
    if (document.visibilityState === "visible") tick();
  };
  lastCheckAt = Date.now();
  const timer = window.setInterval(tick, VERSION_TICK_MS);
  openFormListeners.add(tryAutoReload);
  newBuildListeners.add(tryAutoReload);
  window.addEventListener("pointerdown", onInput, true);
  window.addEventListener("keydown", onInput, true);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    window.clearInterval(timer);
    openFormListeners.delete(tryAutoReload);
    newBuildListeners.delete(tryAutoReload);
    window.removeEventListener("pointerdown", onInput, true);
    window.removeEventListener("keydown", onInput, true);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
