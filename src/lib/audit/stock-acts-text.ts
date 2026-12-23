// Фразы журнала актов из Sheerly (`stock.acts.*`, миграции 526 и 533 и src/lib/stock/acts/runtime.ts).
// Чистый модуль без JSX: его гоняет node --test, разметку добавляет stock-acts.tsx.
// Автора действия ставит лента перед фразой («Система» для событий без автора); «(а)» согласует
// с полом автора gender.ts.

export const STOCK_ACT_VERBS = [
  "created",
  "updated",
  "deleted",
  "rejected",
  "payer_set",
  "posted",
  "unposted",
  "send_failed",
  "settings_saved",
] as const;
export type StockActVerb = (typeof STOCK_ACT_VERBS)[number];

export const STOCK_ACT_AUDIT_CODES: string[] = STOCK_ACT_VERBS.map((v) => `stock.acts.${v}`);

const KINDS: Record<string, [noun: string, genitive: string]> = {
  writeoff: ["акт списания", "акта списания"],
  cooking: ["акт приготовления", "акта приготовления"],
  processing: ["акт переработки", "акта переработки"],
};

export type StockActPhrase = { text: string; lines: string[] };

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

function reasonsChanged(before: unknown, after: unknown): number {
  const map = (v: unknown) => {
    const list = Array.isArray(v) ? v : [];
    return new Map(list.map((r) => [String((r as { externalId?: unknown } | null)?.externalId), JSON.stringify(r)]));
  };
  const b = map(before);
  const a = map(after);
  let n = 0;
  for (const [k, v] of a) if (b.get(k) !== v) n += 1;
  return n;
}

export function stockActPhrase(code: string, d: Record<string, unknown>): StockActPhrase {
  const [noun, genitive] = KINDS[str(d.kind)] ?? KINDS.writeoff;
  const text = (t: string, lines: string[] = []): StockActPhrase => ({ text: t, lines });
  const lineCount = Number(d.lines);
  const positions = lineCount > 0 ? [`Позиций: ${lineCount}`] : [];

  switch (code) {
    case "stock.acts.created":
      return text(`оформил(а) ${noun}`, positions);
    case "stock.acts.updated":
      return text(`изменил(а) ${noun} до проведения`, positions);
    case "stock.acts.deleted":
      return text(
        str(d.source) === "quickresto"
          ? `заметил(а), что черновик ${genitive} удалён в Quick Resto`
          : `удалил(а) ${noun} до проведения`,
      );
    case "stock.acts.rejected": {
      const reason = str(d.reason);
      return text(`отклонил(а) ${noun}`, reason ? [`Причина: ${reason}`] : []);
    }
    case "stock.acts.payer_set": {
      const before = str(d.before);
      const after = str(d.after);
      if (!after) return text(`снял(а) разнесение ${genitive}`, before ? [`Было: ${before}`] : []);
      return text(`разнес(ла) ${noun}: ${after}`, before ? [`${before} → ${after}`] : []);
    }
    case "stock.acts.posted": {
      const payer = str(d.payer);
      if (str(d.source) === "quickresto") return text(`заметил(а), что ${noun} проведён в Quick Resto`);
      return text(`провёл(а) ${noun}`, payer ? [`Кто платит: ${payer}`] : []);
    }
    case "stock.acts.unposted":
      return text(
        str(d.source) === "quickresto"
          ? `заметил(а), что проведение ${genitive} отменено в Quick Resto`
          : `отменил(а) проведение ${genitive}`,
      );
    case "stock.acts.send_failed": {
      const error = str(d.error);
      return text(`не смог(ла) отправить ${noun} в Quick Resto, отправим ещё раз`, error ? [`Ответ: ${error}`] : []);
    }
    case "stock.acts.settings_saved": {
      const before = (d.before ?? {}) as Record<string, unknown>;
      const after = (d.after ?? {}) as Record<string, unknown>;
      // Шаблоны переработки — отдельный блок настроек и отдельная запись журнала.
      if ("processingTemplates" in after) {
        const names = (v: unknown) => (Array.isArray(v) ? v.map((t) => str((t as { name?: unknown } | null)?.name)).filter(Boolean) : []);
        const list = names(after.processingTemplates);
        return text("изменил(а) шаблоны переработки", [list.length ? `Шаблоны: ${list.join(", ")}` : "Шаблонов нет"]);
      }
      const lines: string[] = [];
      if (JSON.stringify(before.defaultStore) !== JSON.stringify(after.defaultStore)) lines.push("Склад по умолчанию изменён");
      if (JSON.stringify(before.categoryRules) !== JSON.stringify(after.categoryRules)) lines.push("Исключения по категориям изменены");
      const n = reasonsChanged(before.reasons, after.reasons);
      if (n > 0) lines.push(`Причины списания: изменено ${n} ${plural(n, "причина", "причины", "причин")}`);
      return text("изменил(а) настройки актов списания", lines);
    }
    default:
      return text("изменил(а) акт");
  }
}
