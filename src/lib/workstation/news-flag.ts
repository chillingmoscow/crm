/**
 * «Только что вошли по ПИНу»: экран ПИНа ставит флаг, станция один раз читает
 * его и показывает «Что нового». Без флага окно само не появляется — ни после
 * перезагрузки, ни после выкатки посреди смены.
 */
const KEY = "ws_news_due";
/** Приветствие входа длится секунды; всё, что старше, — уже не этот вход. */
const MAX_AGE_MS = 60_000;

export function markNewsDue(): void {
  try {
    window.sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    // Хранилище закрыто — окно просто не появится, оно есть в меню.
  }
}

export function takeNewsDue(now: number = Date.now()): boolean {
  try {
    const at = Number(window.sessionStorage.getItem(KEY));
    window.sessionStorage.removeItem(KEY);
    return at > 0 && Math.abs(now - at) <= MAX_AGE_MS;
  } catch {
    return false;
  }
}
