"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { AuthAlert, AuthHeader } from "@/app/(auth)/_components/auth-ui";
import { dropStationKey } from "../actions";

type Phase =
  | { kind: "form" }
  | { kind: "waiting"; code: string; expiresAt: number }
  | { kind: "expired" }
  | { kind: "rejected" };

const POLL_MS = 3000;
const STORAGE_KEY = "workstation-request";

function saveWaiting(code: string, expiresAt: number) {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ code, expiresAt }));
  } catch {
    // без хранилища после перезагрузки придётся отправить запрос заново
  }
}

function clearWaiting() {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // ничего
  }
}

function loadWaiting(): { code: string; expiresAt: number } | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { code?: unknown; expiresAt?: unknown };
    if (typeof v.code === "string" && typeof v.expiresAt === "number" && v.expiresAt > Date.now()) {
      return { code: v.code, expiresAt: v.expiresAt };
    }
  } catch {
    // битая запись — как будто её нет
  }
  clearWaiting();
  return null;
}

/** Регистрация компьютера как рабочей станции: название, код, ожидание подтверждения. */
export function WorkstationRequest({
  notice,
  dropKey,
}: {
  notice: string | null;
  dropKey: boolean;
}) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: "form" });
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const approved = useRef(false);

  // Отключённую станцию или непонятный ключ браузер забывает сам.
  useEffect(() => {
    if (dropKey) void dropStationKey().catch(() => {});
  }, [dropKey]);

  // После перезагрузки страницы возвращаемся к ожиданию, пока код не истёк.
  useEffect(() => {
    if (dropKey) return;
    const saved = loadWaiting();
    if (saved) setPhase({ kind: "waiting", ...saved });
  }, [dropKey]);

  const waiting = phase.kind === "waiting";
  const expiresAt = phase.kind === "waiting" ? phase.expiresAt : 0;

  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    const tick = async () => {
      if (Date.now() >= expiresAt) {
        clearWaiting();
        setPhase({ kind: "expired" });
        return;
      }
      try {
        const res = await fetch("/api/workstation/request", { cache: "no-store" });
        if (stopped || !res.ok) return;
        const { status } = (await res.json()) as { status?: string };
        if (stopped) return;
        if (status === "approved" && !approved.current) {
          approved.current = true;
          clearWaiting();
          router.refresh();
        } else if (status === "rejected") {
          clearWaiting();
          setPhase({ kind: "rejected" });
        } else if (status === "expired") {
          clearWaiting();
          setPhase({ kind: "expired" });
        }
      } catch {
        // сеть мигнула — следующий опрос через 3 секунды
      }
    };
    const timer = window.setInterval(() => void tick(), POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [waiting, expiresAt, router]);

  const send = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      const trimmed = name.trim();
      if (!trimmed || busy) return;
      setBusy(true);
      setError(null);
      try {
        const res = await fetch("/api/workstation/request", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: trimmed }),
        });
        const body = (await res.json().catch(() => ({}))) as {
          code?: string;
          expiresAt?: string;
          error?: string;
        };
        if (!res.ok || !body.code) {
          setError(body.error ?? "Не удалось отправить запрос");
          return;
        }
        const until = body.expiresAt ? Date.parse(body.expiresAt) : Date.now() + 15 * 60 * 1000;
        const expires = Number.isFinite(until) ? until : Date.now() + 15 * 60 * 1000;
        saveWaiting(body.code, expires);
        setPhase({ kind: "waiting", code: body.code, expiresAt: expires });
      } catch {
        setError("Не удалось отправить запрос. Проверьте соединение");
      } finally {
        setBusy(false);
      }
    },
    [name, busy],
  );

  if (phase.kind === "waiting") {
    return (
      <div>
        <AuthHeader
          title="Ждём подтверждения"
          description="Попросите управляющего открыть Организация → Заведения → ваше заведение → Рабочие станции и ввести этот код"
        />
        <p
          role="status"
          aria-label={`Код ${phase.code}`}
          className="mb-6 rounded-xl bg-muted py-6 text-center text-[40px] font-bold leading-none tracking-[0.2em] tabular-nums"
        >
          {phase.code}
        </p>
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Запрос действует 15 минут
        </p>
      </div>
    );
  }

  const done = phase.kind === "expired" || phase.kind === "rejected";

  return (
    <div>
      <AuthHeader
        title={done ? (phase.kind === "expired" ? "Запрос истёк" : "Запрос отклонён") : "Сделать рабочей станцией"}
        description={
          done
            ? undefined
            : "Этот компьютер сможет входить в работу по ПИНу сотрудника. Название увидит управляющий."
        }
      />
      {notice && !done && <AuthAlert>{notice}</AuthAlert>}
      {error && <AuthAlert>{error}</AuthAlert>}
      <form onSubmit={send} className="space-y-4">
        <Field label="Название" id="workstation-name">
          {(control) => (
            <Input
              {...control}
              placeholder="Стойка"
              maxLength={60}
              autoComplete="off"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <Button type="submit" className="w-full" disabled={busy || !name.trim()}>
          {busy && <Loader2 className="animate-spin" aria-hidden />}
          {done ? "Отправить заново" : "Сделать рабочей станцией"}
        </Button>
      </form>
    </div>
  );
}
