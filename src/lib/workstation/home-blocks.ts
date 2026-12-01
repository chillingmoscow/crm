/**
 * Блоки главной рабочей станции: коды, названия и нормализация сохранённой
 * настройки заведения. Чистый модуль без React и Next.
 */

export const HOME_BLOCKS = ["metrics", "shift", "reservations", "tasks", "payouts"] as const;
export type HomeBlock = (typeof HOME_BLOCKS)[number];

export const HOME_BLOCK_META: Record<HomeBlock, { title: string; description: string }> = {
  metrics: { title: "Показатели дня", description: "Плитки сверху: оборот, чаевые, депозиты за рабочий день" },
  shift: {
    title: "Смена сейчас",
    description: "Плитка «На смене» и список: кто сегодня работает, кто пришёл, опаздывает или не отметился",
  },
  reservations: {
    title: "Резервы сегодня",
    description: "Ближайшие гости: время, стол, сколько человек, пометки",
  },
  tasks: {
    title: "Задачи на сегодня",
    description: "Что сделать, кто отвечает, что готово и ждёт проверки",
  },
  payouts: {
    title: "Выплаты сегодня",
    description: "Кому и сколько выдать по плану выплат, отметка «Выдал(а)»",
  },
};

export type HomeBlockSetting = { block: HomeBlock; enabled: boolean };

function isHomeBlock(value: unknown): value is HomeBlock {
  return typeof value === "string" && (HOME_BLOCKS as readonly string[]).includes(value);
}

/**
 * Приводит сохранённую настройку к пяти блокам: неизвестные коды и повторы
 * отбрасываются, недостающие добавляются в конец включёнными.
 */
export function normalizeHomeBlocks(saved: unknown): HomeBlockSetting[] {
  const out: HomeBlockSetting[] = [];
  const seen = new Set<HomeBlock>();
  if (Array.isArray(saved)) {
    for (const item of saved) {
      if (!item || typeof item !== "object") continue;
      const { block, enabled } = item as { block?: unknown; enabled?: unknown };
      if (!isHomeBlock(block) || seen.has(block)) continue;
      seen.add(block);
      out.push({ block, enabled: enabled !== false });
    }
  }
  for (const block of HOME_BLOCKS) {
    if (!seen.has(block)) out.push({ block, enabled: true });
  }
  return out;
}

/** Включённые блоки в сохранённом порядке. */
export function enabledHomeBlocks(saved: unknown): HomeBlock[] {
  return normalizeHomeBlocks(saved)
    .filter((s) => s.enabled)
    .map((s) => s.block);
}
