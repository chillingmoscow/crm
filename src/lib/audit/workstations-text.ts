// Фразы журнала рабочих станций (`org.workstation.*`, миграция 448) и переключателя
// «только с рабочей станции» у должности (`role.station_only_changed`, миграция 447).
// Чистый модуль без JSX: его гоняет node --test, разметку добавляет workstations.tsx.
// Автор действия выводится лентой перед фразой («Система» для событий без автора),
// «(а)» согласует с полом автора gender.ts.

export const WORKSTATION_VERBS = [
  "requested",
  "approved",
  "rejected",
  "revoked",
  "blocked",
  "login",
  "logout",
  "pin_locked",
  "ip_changed",
] as const;
export type WorkstationVerb = (typeof WORKSTATION_VERBS)[number];

export const WORKSTATION_AUDIT_CODES: string[] = [
  ...WORKSTATION_VERBS.map((v) => `org.workstation.${v}`),
  "role.station_only_changed",
];

const BLOCK_REASONS: Record<string, string> = {
  key_reuse: "ключ использован на двух компьютерах",
  session_reuse: "вход открыт на другом устройстве",
  foreign_browser: "вход открыт на другом устройстве",
};

const LOGOUT_REASONS: Record<string, string> = {
  day_end: "вход закрыт в конце рабочего дня",
  session_lost: "вход перестал действовать",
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
    case "org.workstation.requested":
      return text(`запросил(а) рабочую станцию${quoted}`);
    case "org.workstation.approved": {
      const requested = str(d.requestName);
      return text(
        `подтвердил(а) рабочую станцию${quoted}`,
        requested && requested !== name ? [`Имя в запросе: «${requested}»`] : [],
      );
    }
    case "org.workstation.rejected":
      return text(`отклонил(а) запрос рабочей станции${quoted}`);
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
    case "role.station_only_changed":
      return text(
        `${d.station_only === true ? "включил(а)" : "выключил(а)"} для должности${quoted} вход только с рабочей станции`,
      );
    default:
      return text("");
  }
}
