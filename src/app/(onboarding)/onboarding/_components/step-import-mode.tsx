"use client";

import { Database, PencilLine } from "lucide-react";

interface Props {
  onSelect: (mode: "manual" | "quickresto") => void;
  stepLabel?: string;
}

export function StepImportMode({ onSelect, stepLabel = "Шаг 3" }: Props) {
  return (
    <div className="bg-card rounded-2xl border border-border shadow-sm">
      <div className="px-8 pt-8 pb-6 border-b border-border">
        <div className="flex items-center justify-between mb-5">
          <div className="w-12 h-12 rounded-2xl bg-brand/10 flex items-center justify-center">
            <Database className="w-6 h-6 text-brand" />
          </div>
          <span className="text-xs font-medium text-muted-foreground bg-muted/50 px-3 py-1 rounded-full">
            {stepLabel}
          </span>
        </div>
        <h1 className="text-2xl font-semibold text-foreground mb-1">Как начнем настройку?</h1>
        <p className="text-sm text-muted-foreground">Вы можете импортировать данные из Quick Resto или заполнить всё вручную.</p>
      </div>

      <div className="px-8 py-6 space-y-4">
        <button
          type="button"
          onClick={() => onSelect("quickresto")}
          className="w-full text-left rounded-xl border border-border hover:border-brand/60 hover:bg-brand/5 transition-colors p-4"
        >
          <div className="flex items-center gap-3 mb-2">
            <div className="w-9 h-9 rounded-lg bg-brand/15 flex items-center justify-center">
              <Database className="w-4 h-4 text-brand" />
            </div>
            <p className="font-medium text-foreground">Импорт из Quick Resto</p>
          </div>
          <p className="text-sm text-muted-foreground">Подключим аккаунт, выберем сущности и загрузим данные автоматически.</p>
        </button>

        <button
          type="button"
          onClick={() => onSelect("manual")}
          className="w-full text-left rounded-xl border border-border hover:border-brand/60 hover:bg-brand/5 transition-colors p-4"
        >
          <div className="flex items-center gap-3 mb-2">
            <div className="w-9 h-9 rounded-lg bg-brand/15 flex items-center justify-center">
              <PencilLine className="w-4 h-4 text-brand" />
            </div>
            <p className="font-medium text-foreground">Заполнить вручную</p>
          </div>
          <p className="text-sm text-muted-foreground">Создадим аккаунт, заведение и сотрудников шаг за шагом здесь.</p>
        </button>
      </div>
    </div>
  );
}
