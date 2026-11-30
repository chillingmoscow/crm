/**
 * «Прилёт в меню»: после приветствия на `/workstation` аватар сотрудника
 * перелетает в подвал меню на «Резервах» (`/crm/hall`); на телефоне — в
 * аватар верхней панели.
 *
 * Экран приветствия перед переходом пишет в `sessionStorage[WS_ARRIVAL_KEY]`
 * JSON вида `WorkstationArrival` — где аватар стоит на экране в этот момент.
 * Видимый аватар станции (`station-person.tsx`) при монтировании читает его
 * через `takeArrival()` (флаг сразу удаляется), проигрывает FLIP-полёт из
 * `{x, y, size}` в своё место и проявляет имя. Нет флага, он битый или старше
 * `ARRIVAL_MAX_AGE_MS` — аватар просто стоит на месте.
 *
 * Чистый модуль без React и Next; `sessionStorage` трогают только
 * `writeArrival` / `takeArrival` и только в браузере.
 */

export const WS_ARRIVAL_KEY = "ws_arrival";

/** Флаг старше этого — уже не про только что закончившееся приветствие. */
export const ARRIVAL_MAX_AGE_MS = 15_000;

export type WorkstationArrival = {
  /** Левый край круга аватара в координатах окна (`getBoundingClientRect().left`), px. */
  x: number;
  /** Верхний край круга аватара в координатах окна (`getBoundingClientRect().top`), px. */
  y: number;
  /** Диаметр круга аватара, px (на экране приветствия — 112). */
  size: number;
  /** Инициалы (`personInitials`) — если фото нет или оно не загрузилось. */
  initials: string;
  /** Адрес фото для `<img src>` (уже через `avatarImageUrl`) или `null`. */
  avatarUrl: string | null;
  /** Имя вошедшего; пустая строка, если имени в профиле нет. */
  firstName: string;
  /** Когда записано, `Date.now()`. */
  at: number;
};

/** Разбор JSON флага; `null`, если он битый или устарел. */
export function parseArrival(raw: string | null, now: number = Date.now()): WorkstationArrival | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const num = (n: unknown) => typeof n === "number" && Number.isFinite(n);
  if (!num(v.x) || !num(v.y) || !num(v.size) || !num(v.at)) return null;
  if (typeof v.initials !== "string" || typeof v.firstName !== "string") return null;
  if (v.avatarUrl !== null && typeof v.avatarUrl !== "string") return null;
  const at = v.at as number;
  if (now - at > ARRIVAL_MAX_AGE_MS || at - now > ARRIVAL_MAX_AGE_MS) return null;
  return {
    x: v.x as number,
    y: v.y as number,
    size: v.size as number,
    initials: v.initials,
    avatarUrl: v.avatarUrl as string | null,
    firstName: v.firstName,
    at,
  };
}

/** Записать флаг перед переходом в «Резервы». Ошибки хранилища глотает. */
export function writeArrival(arrival: WorkstationArrival): void {
  try {
    window.sessionStorage.setItem(WS_ARRIVAL_KEY, JSON.stringify(arrival));
  } catch {
    // Приватный режим или запрет хранилища: аватар просто появится без полёта.
  }
}

/** Прочитать и сразу удалить флаг (полёт проигрывается один раз). */
export function takeArrival(): WorkstationArrival | null {
  try {
    const raw = window.sessionStorage.getItem(WS_ARRIVAL_KEY);
    window.sessionStorage.removeItem(WS_ARRIVAL_KEY);
    return parseArrival(raw);
  } catch {
    return null;
  }
}
