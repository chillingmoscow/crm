"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";

import { useWorkstationHeartbeat } from "@/components/shared/workstation/use-workstation-heartbeat";
import { unwrapAction } from "@/lib/actions/result";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { AuthAlert, AuthHeader } from "@/app/(auth)/_components/auth-ui";
import { endStaleSession, loginWithPin } from "../actions";

const STALE_FAILED = "Не удалось завершить прежний вход. Обновите страницу";

/** Вход в работу по ПИНу на зарегистрированной станции. */
export function WorkstationPin({
  title,
  stationName,
  stale,
}: {
  title: string;
  stationName: string | null;
  stale: boolean;
}) {
  const router = useRouter();
  useWorkstationHeartbeat();
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Пока прежний вход не закрыт, вводить ПИН рано: иначе он гонялся бы с выходом.
  const [ready, setReady] = useState(!stale);

  useEffect(() => {
    if (!stale) return;
    let cancelled = false;
    void endStaleSession()
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          // Текст отказа уже говорит «попробуйте ещё раз» — здесь путь один: обновить страницу.
          setError(STALE_FAILED);
          return;
        }
        setReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        setError(STALE_FAILED);
      });
    return () => {
      cancelled = true;
    };
  }, [stale]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !ready || pin.length < 4) return;
    setBusy(true);
    setError(null);
    try {
      unwrapAction(await loginWithPin(pin));
      router.replace("/crm/hall");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось войти по ПИНу");
      setPin("");
      setBusy(false);
    }
  }

  return (
    <div>
      <p className="text-sm text-muted-foreground">{title}</p>
      {stationName && <p className="mt-1 text-sm text-muted-foreground">{stationName}</p>}
      <div className="mt-6">
        <AuthHeader title="Войти в работу" />
      </div>
      {error && <AuthAlert>{error}</AuthAlert>}
      <form onSubmit={submit} className="space-y-4">
        <Field label="ПИН" id="workstation-pin">
          {(control) => (
            <Input
              {...control}
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="off"
              autoFocus
              maxLength={8}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
            />
          )}
        </Field>
        <Button type="submit" className="w-full" disabled={busy || !ready || pin.length < 4}>
          {busy && <Loader2 className="animate-spin" aria-hidden />}
          Войти
        </Button>
      </form>
      {/* Здесь будет «Открыть смену» — отдельный этап. */}
    </div>
  );
}
