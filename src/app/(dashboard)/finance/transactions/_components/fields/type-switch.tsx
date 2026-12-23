"use client";

import { SegmentSwitch } from "@/components/shared/segment-switch";
import type { TransactionRow } from "@/types/finance";

import { TYPE_LABEL } from "../../_lib/labels";

type TxType = TransactionRow["type"];

const ALL_TYPES: TxType[] = ["income", "expense", "transfer"];

/** Тип операции — общие чипы-сегменты на всю ширину; только при создании. */
export function TypeSwitch<T extends TxType>({
  value,
  onChange,
  transferBlocked = false,
  types = ALL_TYPES as T[],
}: {
  value: T;
  onChange: (next: T) => void;
  transferBlocked?: boolean;
  /** Какие типы предлагать; по умолчанию все три. */
  types?: T[];
}) {
  return (
    <div className="space-y-2">
      <SegmentSwitch
        ariaLabel="Тип операции"
        value={value}
        onChange={onChange}
        options={types.map((type) => ({
          value: type,
          label: TYPE_LABEL[type],
          disabled: type === "transfer" && transferBlocked,
        }))}
        className="flex h-10 w-full"
        buttonClassName="flex-1 text-sm font-medium"
      />
      {transferBlocked && types.includes("transfer" as T) ? (
        <p className="text-xs text-muted-foreground">Для перевода нужно хотя бы два счёта</p>
      ) : null}
    </div>
  );
}
