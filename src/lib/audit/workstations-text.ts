// Фразы журнала рабочих станций (`org.workstation.*`, миграции 456, 463 и 478).
// Чистый модуль без JSX: его гоняет node --test, разметку добавляет workstations.tsx.
// Автор действия выводится лентой перед фразой («Система» для событий без автора),
// «(а)» согласует с полом автора gender.ts.

import { HOME_BLOCK_META, normalizeHomeBlocks } from "../workstation/home-blocks.ts";

export const WORKSTATION_VERBS = [
  "created",
  "code_issued",
  "activated",
  "codes_reset",
  "revoked",
  "blocked",
  "login",
  "logout",
  "pin_locked",
  "ip_changed",
  "home_changed",
] as const;
export type WorkstationVerb = (typeof WORKSTATION_VERBS)[number];

export const WORKSTATION_AUDIT_CODES: string[] = WORKSTATION_VERBS.map((v) => `org.workstation.${v}`);

const BLOCK_REASONS: Record<string, string> = {
  key_reuse: "ключ использован на двух компьютерах",
  foreign_browser: "вход станции перенесён в другой браузер",
};

const LOGOUT_REASONS: Record<string, string> = {
  day_end: "вход закрыт в конце рабочего дня",
  session_lost: "вход перестал действовать",
  session_reuse: "вход открыт на другом устройстве — вход закрыт",
  replaced: "на станции вошёл другой сотрудник",
};

export interface WorkstationPhrase {
  text: string;
  lines: string[];
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

export function workstationPhrase(code: string, d: Record<string, unknown>): WorkstationPhrase {
  const name = str(d.name);
  const quoted = name ? ` «${name}»` : "";
  const text = (t: string, lines: string[] = []): WorkstationPhrase => ({ text: t, lines });

  switch (code) {
    case "org.workstation.created":
      return text(`добавил(а) рабочую станцию${quoted}`);
    case "org.workstation.code_issued":
      return text(`выдал(а) код подключения станции${quoted}`);
    case "org.workstation.activated":
      return text(`подключил(а) рабочую станцию${quoted}`);
    case "org.workstation.codes_reset": {
      // Одна строка на заведение: затронутые станции — в details.stations.
      const list = Array.isArray(d.stations) ? d.stations : [];
      const names = list
        .map((x) => str((x as { name?: unknown } | null)?.name))
        .filter(Boolean)
        .map((n) => `«${n}»`);
      return text(
        "Система сбросила коды подключения станций: слишком много неверных попыток",
        names.length ? [`Станции: ${names.join(", ")}`] : [],
      );
    }
    case "org.workstation.revoked":
      return text(`отозвал(а) рабочую станцию${quoted}`);
    case "org.workstation.blocked": {
      const reason = BLOCK_REASONS[str(d.reason)];
      return text(`заблокировал(а) станцию${quoted}${reason ? `: ${reason}` : ""}`);
    }
    case "org.workstation.login":
      return text(`начал(а) работу на ${name ? `станции${quoted}` : "рабочей станции"}`);
    case "org.workstation.logout": {
      const reason = LOGOUT_REASONS[str(d.reason)];
      return text(
        `завершил(а) работу на ${name ? `станции${quoted}` : "рабочей станции"}${reason ? `: ${reason}` : ""}`,
      );
    }
    case "org.workstation.pin_locked": {
      const failures = Number(d.failures) > 0 ? Number(d.failures) : 5;
      const minutes = Number(d.lockedMinutes) > 0 ? Number(d.lockedMinutes) : 5;
      return text(
        `заблокировал(а) ввод ПИН на ${name ? `станции${quoted}` : "рабочей станции"}: ` +
          `${failures} ${plural(failures, "неверный ПИН", "неверных ПИНа", "неверных ПИНов")}, ` +
          `на ${minutes} ${plural(minutes, "минуту", "минуты", "минут")}`,
      );
    }
    case "org.workstation.ip_changed": {
      const ip = str(d.to);
      return text(
        `заметил(а), что ${name ? `станция${quoted}` : "рабочая станция"} работает с нового адреса${ip ? ` ${ip}` : ""}`,
      );
    }
    case "org.workstation.home_changed": {
      // details.checkInSound — переключатель «Звук при отметке прихода» (миграция 478).
      if (typeof d.checkInSound === "boolean")
        return text(`${d.checkInSound ? "включил(а)" : "выключил(а)"} звук при отметке прихода на станциях`);
      // details.blocks — новый список целиком: порядок показанных блоков и выключенные.
      if (!Array.isArray(d.blocks) || d.blocks.length === 0) return text("изменил(а) главный экран станции");
      const blocks = normalizeHomeBlocks(d.blocks);
      const titles = (enabled: boolean) =>
        blocks.filter((b) => b.enabled === enabled).map((b) => HOME_BLOCK_META[b.block].title);
      const shown = titles(true);
      const hidden = titles(false);
      return text("изменил(а) главный экран станции", [
        shown.length ? `Показывать: ${shown.join(", ")}` : "Все блоки скрыты",
        ...(hidden.length ? [`Скрыты: ${hidden.join(", ")}`] : []),
      ]);
    }
    default:
      return text("");
  }
}
