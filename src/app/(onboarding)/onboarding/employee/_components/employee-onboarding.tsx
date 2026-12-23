"use client";

import { SheerlyLogo } from "@/app/(auth)/_components/sheerly-logo";
import { useRouter } from "next/navigation";
import { StepProfile, type ProfileInitialData } from "../../_components/step-profile";

interface Props {
  initialProfile: ProfileInitialData;
  telegramClientId: string | null;
}

export function EmployeeOnboarding({ initialProfile, telegramClientId }: Props) {
  const router = useRouter();

  return (
    <div className="min-h-dvh bg-muted/50 flex flex-col">

      {/* ── Header ───────────────────────────────────────────────────────── */}
      <header className="bg-card border-b border-border shrink-0">
        <div className="max-w-[560px] mx-auto px-6 h-16 flex items-center justify-between">
          <SheerlyLogo className="h-6 w-auto" />
          <span className="text-sm text-muted-foreground tabular-nums">
            1&thinsp;/&thinsp;1
          </span>
        </div>
      </header>

      {/* ── Progress bar (full — only one step) ──────────────────────────── */}
      <div className="h-0.5 bg-brand shrink-0" />

      {/* ── Content ──────────────────────────────────────────────────────── */}
      <main className="flex-1 flex items-start justify-center p-4 pt-10 pb-16">
        <div className="w-full max-w-[520px]">
          <StepProfile
            initial={initialProfile}
            telegramClientId={telegramClientId}
            stepLabel="Шаг 1 из 1"
            onNext={() => router.push("/dashboard")}
          />
        </div>
      </main>

    </div>
  );
}
