"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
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
/** Чуть меньше срока cookie на сервере (`TELEGRAM_NONCE_MAX_AGE`, 12 часов). */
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
export function ConnectTelegramButton({ clientId, connected, onConnected }: {
  clientId: string;
  connected: boolean;
  onConnected?: (telegramId: string) => void;
}) {
  const [done, setDone] = useState(false);
  const [preparing, setPreparing] = useState(true);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [attempts] = useState(createAttempts);
  const nonce = useRef<{ value: string; at: number } | null>(null);
  const isConnected = connected || done;

  const prepare = useCallback(async () => {
    setPreparing(true);
    try {
      const [, issued] = await Promise.all([
        loadLibrary(),
        post<{ nonce?: string }>("/api/telegram-login/nonce", {}, 15_000),
      ]);
      if (!issued.nonce) throw new Error(FAILED);
      nonce.current = { value: issued.nonce, at: Date.now() };
    } finally {
      setPreparing(false);
    }
  }, []);

  useEffect(() => {
    prepare().catch(() => { /* скажем при нажатии: до него вход никому не нужен */ });
    return () => attempts.cancel();
  }, [prepare, attempts]);

  const finish = async (result: LoginResult) => {
    setNote("");
    if (!result.id_token) {
      setError(result.error === "popup_closed" ? "Окно Telegram закрыто, вход не завершён" : FAILED);
      return;
    }
    setError("");
    setSaving(true);
    try {
      const { telegramId, switched, warning } = unwrapAction(
        await post<ActionResult<TelegramConnection>>("/api/telegram-login", { token: result.id_token }),
      );
      setDone(true);
      onConnected?.(telegramId);
      toast.success("Telegram подключён", switched
        ? { description: "В рабочие чаты нужны новые приглашения: попросите управляющего их отправить", duration: 15000 }
        : undefined);
      if (warning) toast.warning(warning, { duration: 30000 });
    } catch (e) {
      setError(actionErrorMessage(e, FAILED));
    } finally {
      setSaving(false);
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
      api.init({ client_id: Number(clientId), scope: ["profile", "write"], lang: "ru", nonce: issued.value });
      api.open(attempts.start((result: LoginResult) => void finish(result)));
    } catch (e) {
      console.error("[telegram-login]", e);
      setNote("");
      setError(FAILED);
    }
  };

  return (
    <div className="flex flex-col items-start gap-2">
      {isConnected ? <p className="text-sm">Telegram подключён</p> : null}
      <Button type="button" variant="outline" onClick={open} disabled={saving || preparing} aria-busy={saving || preparing || undefined}>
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
