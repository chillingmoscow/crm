"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { AuthAlert, AuthHeader } from "@/app/(auth)/_components/auth-ui";
import { normalizeActivationCode } from "@/lib/workstation/activation-code";
import { dropStationKey } from "../actions";

/**
 * Временная форма подключения кодом (экран перестраивается отдельной задачей):
 * вводит код и отправляет его на `/api/workstation/activate`.
 */
export function WorkstationRequest({
  notice,
  dropKey,
}: {
  notice: string | null;
  dropKey: boolean;
}) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Отключённую станцию или непонятный ключ браузер забывает сам.
  useEffect(() => {
    if (dropKey) void dropStationKey().catch(() => {});
  }, [dropKey]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeActivationCode(code);
    if (!normalized) {
      setError("Код — шесть цифр");
      return;
    }
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/workstation/activate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: normalized }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(body.error ?? "Не удалось подключить станцию");
        return;
      }
      router.refresh();
    } catch {
      setError("Не удалось подключить станцию. Проверьте соединение");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <AuthHeader title="Подключить компьютер" description="Введите код, который выдал управляющий" />
      {notice && <AuthAlert>{notice}</AuthAlert>}
      {error && <AuthAlert>{error}</AuthAlert>}
      <form onSubmit={send} className="space-y-4">
        <Field label="Код" id="workstation-code">
          {(control) => (
            <Input
              {...control}
              inputMode="numeric"
              autoComplete="off"
              placeholder="000 000"
              maxLength={7}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          )}
        </Field>
        <Button type="submit" className="w-full" disabled={busy || !code.trim()}>
          {busy && <Loader2 className="animate-spin" aria-hidden />}
          Подключить
        </Button>
      </form>
    </div>
  );
}
