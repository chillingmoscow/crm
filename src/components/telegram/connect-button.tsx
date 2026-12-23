"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { actionErrorMessage, unwrapAction, type ActionResult } from "@/lib/actions/result";
import { createAttempts, createLibraryLoader } from "@/lib/telegram-login/client";
import type { TelegramConnection } from "@/lib/telegram-login/connect";

type LoginResult = { id_token?: string; error?: string };
type TelegramLoginApi = {
  init: (options: { client_id: number; scope: string[]; lang: string; nonce: string }) => void;
  open: (callback: (result: LoginResult) => void) => void;
};
const loginApi = () => (window as unknown as { Telegram?: { Login?: TelegramLoginApi } }).Telegram?.Login;

const loadLibrary = createLibraryLoader({
  isReady: () => Boolean(loginApi()),
  timeoutMs: 15_000,
  inject: (onload, onerror) => {
    const script = document.createElement("script");
    script.src = "https://oauth.telegram.org/js/telegram-login.js?6";
    script.async = true;
    script.onload = onload;
    script.onerror = onerror;
    document.head.appendChild(script);
    return () => script.remove();
  },
});

const FAILED = "Не удалось подключить Telegram. Попробуйте ещё раз";
const OFFLINE = "Нет связи с сервером. Проверьте интернет и нажмите ещё раз";
/** Чуть меньше срока cookie на сервере (12 часов). */
const NONCE_FRESH_MS = 11 * 60 * 60 * 1000;

async function post<T>(url: string, body: unknown, timeoutMs?: number): Promise<T> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
    });
    return (await response.json()) as T;
  } catch {
    throw new Error(OFFLINE);
  }
}

/**
 * «Подключить Telegram»: официальное окно входа Telegram, ID записывает сервер.
 * Окно открывается прямо из нажатия — иначе браузер его заблокирует, поэтому
 * библиотека и одноразовое число входа готовятся заранее. Страницу с кнопкой
 * добавить в `TELEGRAM_LOGIN_PATHS`.
 */
export function ConnectTelegramButton({ clientId, connected, primary = false, onConnected }: {
  clientId: string;
  connected: boolean;
  /** Главная кнопка экрана: синяя, во всю ширину; об успехе говорит сам экран, без уведомления. */
  primary?: boolean;
  onConnected?: (telegramId: string) => void;
}) {
  const [done, setDone] = useState(false);
  const [preparing, setPreparing] = useState(true);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [attempts] = useState(createAttempts);
  const nonce = useRef<{ value: string; at: number } | null>(null);
  /** Идёт вход или запись: число сейчас не обновляем. */
  const busy = useRef(false);
  const isConnected = connected || done;

  const loadNonce = useCallback(async () => {
    const issued = await post<{ nonce?: string }>("/api/telegram-login/nonce", {}, 15_000);
    if (!issued.nonce) throw new Error(FAILED);
    nonce.current = { value: issued.nonce, at: Date.now() };
  }, []);

  const prepare = useCallback(async () => {
    setPreparing(true);
    try {
      await Promise.all([loadLibrary(), loadNonce()]);
    } finally {
      setPreparing(false);
    }
  }, [loadNonce]);

  useEffect(() => {
    prepare().catch(() => { /* скажем при нажатии: до него вход никому не нужен */ });
    return () => attempts.cancel();
  }, [prepare, attempts]);

  // Пока вкладка была скрыта, число могли использовать в другой: берём действующее.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== "visible" || busy.current) return;
      loadNonce().catch(() => { /* останется прежнее, сервер попросит войти ещё раз */ });
    };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [loadNonce]);

  const finish = async (result: LoginResult) => {
    setNote("");
    if (!result.id_token) {
      busy.current = false;
      setError(result.error === "popup_closed" ? "Окно Telegram закрыто, вход не завершён" : FAILED);
      return;
    }
    setError("");
    setSaving(true);
    try {
      const { telegramId, switched, warning } = unwrapAction(
        await post<ActionResult<TelegramConnection>>("/api/telegram-login", {
          token: result.id_token,
          page: window.location.pathname + window.location.search,
        }),
      );
      setDone(true);
      onConnected?.(telegramId);
      if (!primary) toast.success("Telegram подключён", switched
        ? {
            description: window.location.pathname === "/profile/chats"
              ? "Вступите в рабочие чаты заново"
              : "В рабочие чаты нужны новые приглашения: попросите управляющего их отправить",
            duration: 15000,
          }
        : undefined);
      if (warning) toast.warning(warning, { duration: 30000 });
    } catch (e) {
      setError(actionErrorMessage(e, FAILED));
    } finally {
      setSaving(false);
      busy.current = false;
      // Число одноразовое: для следующей попытки берём новое.
      nonce.current = null;
      prepare().catch(() => { /* повторим при нажатии */ });
    }
  };

  const open = () => {
    setError("");
    const api = loginApi();
    const issued = nonce.current;
    if (!api || !issued || Date.now() - issued.at > NONCE_FRESH_MS) {
      setNote("");
      prepare().then(
        () => setNote("Вход Telegram загружен. Нажмите ещё раз"),
        (e) => setError(actionErrorMessage(e, FAILED)),
      );
      return;
    }
    setNote("Подтвердите вход в окне Telegram. Если оно не открылось, разрешите всплывающие окна и нажмите ещё раз");
    try {
      busy.current = true;
      api.init({ client_id: Number(clientId), scope: ["profile", "write"], lang: "ru", nonce: issued.value });
      api.open(attempts.start((result: LoginResult) => void finish(result)));
    } catch (e) {
      console.error("[telegram-login]", e);
      busy.current = false;
      setNote("");
      setError(FAILED);
    }
  };

  return (
    <div className={cn("flex flex-col gap-2", primary ? "items-stretch" : "items-start")}>
      {isConnected ? <p className="text-sm">Telegram подключён</p> : null}
      <Button type="button" variant={primary ? "default" : "outline"} size={primary ? "lg" : "default"} onClick={open} disabled={saving || preparing} aria-busy={saving || preparing || undefined}>
        {saving || preparing ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
        {saving ? "Подключаем…" : isConnected ? "Подключить другой" : "Подключить Telegram"}
      </Button>
      {error ? (
        <p role="alert" className="text-xs text-destructive">{error}</p>
      ) : note ? (
        <p role="status" className="text-xs text-muted-foreground">{note}</p>
      ) : isConnected ? (
        <p className="text-xs text-muted-foreground">
          Если подключить другой, бот уберёт прежний аккаунт из рабочих чатов, а приглашения понадобятся новые
        </p>
      ) : null}
    </div>
  );
}
