"use client";

import { useState } from "react";
import { Send } from "lucide-react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { useExitValue } from "@/hooks/use-exit-value";
import { deploySafe } from "@/lib/deploy/client";
import type { MedbookPart } from "@/lib/people/medbook-status";
import { cn } from "@/lib/utils";
import { previewMedbookReminder, sendMedbookReminder } from "../medbook-reminder-actions";

type Preview = {
  userId: string;
  html: string;
  lines: MedbookPart[][];
  chatTitle: string;
  lastSent: string | null;
};

const loadPreview = deploySafe(previewMedbookReminder);
const send = deploySafe(sendMedbookReminder);

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && /[а-яё]/i.test(error.message) ? error.message : fallback;

/** Напоминание о медкнижке: текст целиком показывается до отправки. */
export function useMedbookReminder() {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const shown = useExitValue(preview);

  const open = async (userId: string) => {
    if (loadingId) return;
    setLoadingId(userId);
    try {
      const result = await loadPreview(userId);
      if (result.ok) setPreview({ userId, ...result.data });
      else toast.error(result.error);
    } catch (error) {
      toast.error(errorMessage(error, "Не удалось подготовить напоминание"));
    } finally {
      setLoadingId(null);
    }
  };

  const confirm = async () => {
    if (!preview) return;
    setSending(true);
    try {
      const result = await send(preview.userId, preview.html);
      if (result.ok) toast.success("Напоминание отправлено");
      else toast.error(result.error);
    } catch (error) {
      toast.error(errorMessage(error, "Не удалось отправить напоминание"));
    } finally {
      setSending(false);
      setPreview(null);
    }
  };

  const dialog = (
    <ConfirmDialog
      icon={Send}
      open={Boolean(preview)}
      onOpenChange={(next) => {
        if (!next) setPreview(null);
      }}
      title={`Напомнить в «${shown?.chatTitle ?? ""}»?`}
      description={
        <>
          <span className="block rounded-lg bg-muted px-3 py-2.5 text-foreground">
            {shown?.lines.map((line, i) => (
              <span key={i} className={cn("block", !line.length && "h-2")}>
                {line.map((part, j) => (
                  <span
                    key={j}
                    className={cn(part.bold && "font-semibold", part.mention && "font-medium text-brand")}
                  >
                    {part.text}
                  </span>
                ))}
              </span>
            ))}
          </span>
          {shown?.lastSent && (
            <span className="mt-2 block">Уже напоминали {shown.lastSent}.</span>
          )}
        </>
      }
      confirmLabel="Отправить"
      pendingLabel="Отправляем…"
      busy={sending}
      onConfirm={confirm}
    />
  );

  return { open, loadingId, dialog };
}
