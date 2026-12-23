"use client";

import { createContext, useContext, useId, type ReactNode } from "react";
import { AlertCircle, Loader2 } from "lucide-react";

import { ProfileSection } from "@/components/shared/profile-section";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

/**
 * Где показаны шаги Quick Resto: `wizard` — первый запуск (крупная карточка по
 * центру), `section` — «Интеграции», там шаг выглядит обычной секцией настроек.
 */
const StepViewContext = createContext<"wizard" | "section">("wizard");
export const QuickRestoStepView = StepViewContext.Provider;

/** Каркас шага: заголовок, номер шага, содержимое, «Назад» и действие. */
export function QuickRestoStep({
  icon,
  title,
  description,
  stepLabel,
  children,
  onBack,
  nextLabel,
  onNext,
  loading = false,
  nextDisabled = false,
  onSkipIntegration,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  stepLabel: string;
  children: ReactNode;
  onBack: () => void;
  nextLabel: string;
  onNext: () => void;
  loading?: boolean;
  nextDisabled?: boolean;
  onSkipIntegration?: () => void;
}) {
  const view = useContext(StepViewContext);
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!loading && !nextDisabled) onNext();
  };
  const spinner = loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null;

  if (view === "section") {
    return (
      <ProfileSection
        title={title}
        description={description}
        actions={<span className="text-[13px] text-muted-foreground">{stepLabel}</span>}
      >
        <form onSubmit={submit} noValidate className="flex min-w-0 flex-col gap-5">
          {children}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={onBack} disabled={loading}>
              Назад
            </Button>
            <Button type="submit" disabled={loading || nextDisabled}>
              {spinner}
              {nextLabel}
            </Button>
          </div>
        </form>
      </ProfileSection>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="rounded-2xl border border-border bg-card shadow-sm">
      <div className="border-b border-border px-5 pb-6 pt-6 sm:px-8 sm:pt-8">
        <div className="mb-5 flex items-center justify-between">
          <div className="flex size-12 items-center justify-center rounded-2xl bg-brand/10 text-brand [&_svg]:size-6">
            {icon}
          </div>
          <span className="rounded-full bg-muted/50 px-3 py-1 text-xs font-medium text-muted-foreground">
            {stepLabel}
          </span>
        </div>
        <h1 className="mb-1 text-2xl font-semibold text-foreground">{title}</h1>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      <div className="flex flex-col gap-4 px-5 py-6 sm:px-8">{children}</div>
      <div className="flex gap-3 px-5 pb-6 sm:px-8 sm:pb-8">
        <button
          type="button"
          onClick={onBack}
          disabled={loading}
          className="h-12 flex-1 rounded-xl border border-border bg-card text-sm font-medium text-foreground transition-colors hover:bg-muted/50 disabled:opacity-50"
        >
          Назад
        </button>
        <button
          type="submit"
          disabled={loading || nextDisabled}
          className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-brand text-sm font-medium text-brand-foreground transition-colors hover:bg-brand-hover disabled:opacity-50"
        >
          {spinner}
          {nextLabel}
        </button>
      </div>
      {onSkipIntegration ? (
        <div className="-mt-2 px-5 pb-6 sm:-mt-4 sm:px-8 sm:pb-8">
          <button
            type="button"
            onClick={onSkipIntegration}
            className="touch-target text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            Пропустить интеграцию и заполнить вручную
          </button>
        </div>
      ) : null}
    </form>
  );
}

/** Поле шага: в интеграциях обычного размера, в первом запуске крупное. */
export function QuickRestoField({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "password";
  placeholder?: string;
}) {
  const id = useId();
  const view = useContext(StepViewContext);
  return (
    <Field id={id} label={label}>
      {(control) => (
        <Input
          {...control}
          type={type}
          autoComplete="off"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          className={view === "wizard" ? "h-12 rounded-xl px-4" : undefined}
        />
      )}
    </Field>
  );
}

/** Что сделать в самом Quick Resto. */
export function QuickRestoInstruction({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-muted/50 p-4 text-sm">{children}</div>
  );
}

export function QuickRestoStepWarning({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm"
    >
      <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-2">{children}</div>
    </div>
  );
}
