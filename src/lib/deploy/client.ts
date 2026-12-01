"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { clearStationPages } from "../workstation/station-sw.ts";
import { clearDraft, markDraftsForRestore, takeRestoreMarks, writeDraft } from "./drafts.ts";
import { classifyActionFailure, RELOADING_TEXT } from "./failure.ts";
import {
  canAutoReload, compareBuild, reloadAlreadyTried, versionCheckDue, VERSION_TICK_MS,
} from "./version-watch.ts";

/**
 * Безопасная выкатка на стороне браузера (Павел, 01.12.2026): во время деплоя
 * ничего не теряется и не задваивается.
 *
 * - Версия сборки страницы — `NEXT_PUBLIC_BUILD_ID` (next.config, git sha);
 *   сервера — `/api/version`. Наблюдатель (`startVersionWatch`, `DeployGuard`
 *   в корневом layout) сверяет их раз в минуту, пока вкладка видна, и сразу
 *   после сбоя действия.
 * - Сбой действия (`reportActionFailure`): «старая страница» — сразу
 *   перезагрузка на новую версию; обрыв сети — сначала спросить версию: новая
 *   сборка — перезагрузка, та же — ошибка остаётся в форме (повтор с тем же
 *   ключом запроса база узнает).
 * - Перезагрузка (`reloadForNewBuild`) отмечает черновики открытых форм
 *   (`useDeployDraft`), стирает сохранённые станцией страницы прошлой сборки и
 *   перезагружает тот же адрес. Форма после загрузки берёт черновик
 *   (`takeRestoredDraft`) и показывает плашку. Сохранять заново — человеку.
 * - Новая сборка без ошибки: страница обновляется сама, когда не открыта ни
 *   одна форма или окно и человек не печатает (`canAutoReload`).
 */

export const CURRENT_BUILD: string | null = process.env.NEXT_PUBLIC_BUILD_ID ?? null;
const ENABLED = process.env.NODE_ENV === "production" && !!CURRENT_BUILD;
const VERSION_TIMEOUT_MS = 5_000;
const RELOAD_GUARD_KEY = "sheerly:deploy-skew-reload";
const RELOAD_GUARD_MS = 15_000;
const TRIED_KEY = "sheerly:deploy-reload-tried";

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** Сборка на сервере сейчас или `null` (нет ответа). */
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

/**
 * Перезагрузить страницу на новую версию, сохранив черновики открытых форм.
 * Не чаще раза в 15 с (иначе повторяющаяся ошибка зациклила бы перезагрузку).
 * Возвращает true, если перезагрузка началась.
 */
export function reloadForNewBuild(): boolean {
  if (typeof window === "undefined") return false;
  if (reloading) return true;
  const s = storage();
  const last = Number(s?.getItem(RELOAD_GUARD_KEY) ?? 0);
  if (Date.now() - last < RELOAD_GUARD_MS) return false;
  reloading = true;
  try {
    s?.setItem(RELOAD_GUARD_KEY, String(Date.now()));
    if (serverBuild && CURRENT_BUILD) s?.setItem(TRIED_KEY, JSON.stringify({ from: CURRENT_BUILD, to: serverBuild, at: Date.now() }));
  } catch {
    /* хранилище недоступно — перезагрузка всё равно нужна */
  }
  markOpenDrafts();
  // Станция: страницы прошлой сборки в кэше service worker больше не нужны.
  void Promise.race([clearStationPages(), new Promise((r) => setTimeout(r, 300))]).finally(() => {
    window.location.reload();
  });
  return true;
}

function noteServerBuild(build: string | null): "same" | "new" | "unknown" {
  const verdict = compareBuild(CURRENT_BUILD, build);
  if (build) serverBuild = build;
  if (verdict === "new") newBuildSeen = true;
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
 * версию; обрыв — проверить версию и перезагрузиться, только если сборка
 * новая. Возвращает true, если страница перезагружается.
 */
export async function reportActionFailure(error: unknown): Promise<boolean> {
  const kind = classifyActionFailure(error);
  if (!kind || typeof window === "undefined") return false;
  if (kind === "stale") return reloadForNewBuild();
  const verdict = await checkServerBuild();
  return verdict === "new" ? reloadForNewBuild() : false;
}

/**
 * Обёртка серверного действия для пишущих форм: сбой из-за выкатки ведёт к
 * перезагрузке с черновиком, а форма показывает «Приложение обновилось…»
 * вместо технической ошибки. Остальные ошибки проходят как есть.
 */
export function deploySafe<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return async (...args: A) => {
    try {
      return await fn(...args);
    } catch (e) {
      if (await reportActionFailure(e)) throw new Error(RELOADING_TEXT);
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
  restored = s ? takeRestoreMarks(s, path(), Date.now()) : new Map();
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
    if (s) writeDraft(s, form, path(), JSON.parse(json), Date.now());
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
    if (!newBuildSeen || reloading) return;
    const now = Date.now();
    if (reloadAlreadyTried(readTried(), CURRENT_BUILD, serverBuild, now)) return;
    if (!canAutoReload({ openForms, dialogOpen: dialogOpen(), editing: editing(), lastInputAt, now })) return;
    reloadForNewBuild();
  };
  const tick = () => {
    const visible = document.visibilityState === "visible";
    if (versionCheckDue({ visible, inFlight: checking !== null, lastCheckAt, now: Date.now() })) {
      void checkServerBuild().then(tryAutoReload);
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
  window.addEventListener("pointerdown", onInput, true);
  window.addEventListener("keydown", onInput, true);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    window.clearInterval(timer);
    openFormListeners.delete(tryAutoReload);
    window.removeEventListener("pointerdown", onInput, true);
    window.removeEventListener("keydown", onInput, true);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
