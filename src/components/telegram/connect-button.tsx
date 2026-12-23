"use client";

import { useEffect, useState } from "react";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { actionErrorMessage, unwrapAction } from "@/lib/actions/result";
import { deploySafe } from "@/lib/deploy/client";
import { connectTelegram as connectTelegramRaw } from "@/lib/telegram-login/actions";

const connectTelegram = deploySafe(connectTelegramRaw);

type LoginResult = { id_token?: string; error?: string };
type TelegramLoginApi = {
  init: (options: { client_id: number; scope: string[]; lang: string }, callback: (result: LoginResult) => void) => void;
  open: () => void;
};
const loginApi = () => (window as unknown as { Telegram?: { Login?: TelegramLoginApi } }).Telegram?.Login;

const SCRIPT_URL = "https://oauth.telegram.org/js/telegram-login.js?6";
let loading: Promise<void> | null = null;

/** Библиотека входа Telegram, одна на страницу. После сбоя следующий вызов пробует снова. */
function loadLibrary(): Promise<void> {
  if (loginApi()) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      loading = null;
      reject(new Error("Не удалось загрузить вход Telegram. Проверьте интернет и нажмите ещё раз"));
    };
    document.head.appendChild(script);
  });
  return loading;
}

const FAILED = "Не удалось подключить Telegram. Попробуйте ещё раз";

/**
 * «Подключить Telegram»: официальное окно входа Telegram, ID записывает сервер.
 * Окно открывается прямо из нажатия — иначе браузер его заблокирует, поэтому
 * библиотека загружается заранее. Страницу с кнопкой добавить в `TELEGRAM_LOGIN_PATHS`.
 */
export function ConnectTelegramButton({ clientId, connected, onConnected }: {
  clientId: string;
  connected: boolean;
  onConnected?: (telegramId: string) => void;
}) {
  const [done, setDone] = useState(false);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const isConnected = connected || done;

  useEffect(() => {
    let active = true;
    loadLibrary().then(
      () => { if (active) setReady(true); },
      () => { /* скажем при нажатии: до него вход никому не нужен */ },
    );
    return () => { active = false; };
  }, []);

  const finish = async (result: LoginResult) => {
    setNote("");
    if (!result.id_token) {
      setError(result.error === "popup_closed" ? "Окно Telegram закрыто, вход не завершён" : FAILED);
      return;
    }
    setSaving(true);
    try {
      const { telegramId, warning } = unwrapAction(await connectTelegram(result.id_token));
      setDone(true);
      onConnected?.(telegramId);
      toast.success("Telegram подключён");
      if (warning) toast.warning(warning, { duration: 30000 });
    } catch (e) {
      setError(actionErrorMessage(e, FAILED));
    } finally {
      setSaving(false);
    }
  };

  const open = () => {
    setError("");
    const api = loginApi();
    if (!api) {
      loadLibrary().then(
        () => { setReady(true); setNote("Вход Telegram загружен. Нажмите ещё раз"); },
        (e) => setError(actionErrorMessage(e, FAILED)),
      );
      return;
    }
    setNote("Подтвердите вход в окне Telegram. Если оно не открылось, разрешите всплывающие окна и нажмите ещё раз");
    try {
      api.init({ client_id: Number(clientId), scope: ["profile", "write"], lang: "ru" }, (result) => void finish(result));
      api.open();
    } catch (e) {
      console.error("[telegram-login]", e);
      setNote("");
      setError(FAILED);
    }
  };

  return (
    <div className="flex flex-col items-start gap-2">
      {isConnected ? <p className="text-sm">Telegram подключён</p> : null}
      <Button type="button" variant="outline" onClick={open} disabled={saving} aria-busy={saving || !ready || undefined}>
        {saving ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
        {saving ? "Подключаем…" : isConnected ? "Подключить другой" : "Подключить Telegram"}
      </Button>
      {error ? (
        <p role="alert" className="text-xs text-destructive">{error}</p>
      ) : note ? (
        <p role="status" className="text-xs text-muted-foreground">{note}</p>
      ) : isConnected ? (
        <p className="text-xs text-muted-foreground">Если подключить другой, бот уберёт прежний аккаунт из рабочих чатов</p>
      ) : null}
    </div>
  );
}
