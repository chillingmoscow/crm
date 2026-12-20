/**
 * Звук при отметке прихода на станции (дизайн 2026-12-01-station-comfort, п. 4):
 * короткий тон, синтезированный WebAudio, без файлов. Вовремя — светлый «дзынь»
 * из двух нот, с опозданием — мягкий нейтральный тон, без смены и повторный ПИН —
 * тихий, день рождения — короткие фанфары. Играет, когда окно становится
 * приветствием, если в заведении включено
 * «Звук при отметке прихода» (карточка заведения → «Рабочие станции»).
 *
 * Браузер не даёт звучать странице, с которой ещё не взаимодействовали:
 * `unlockCheckInSound()` создаёт и будит звук на первом нажатии (клавиша, мышь,
 * касание). Выбор тона и ноты — чистые (`checkInTone`, `CHECK_IN_TONES`), их
 * гоняет `node --test`; WebAudio трогают только `unlockCheckInSound` и
 * `playCheckInTone` и только в браузере.
 */

export type CheckInTone = "onTime" | "late" | "quiet" | "birthday";

type ToneInput = {
  status: "marked" | "already";
  shift: unknown | null;
  lateMinutes: number | null;
  /** Сегодня день рождения отметившегося (признак из базы). */
  birthday?: boolean;
};

/**
 * Какой тон: повтор — тихий; первая отметка в день рождения — фанфары (и с опозданием,
 * и без смены); иначе без смены — тихий, со сменой — по опозданию (как фразы приветствия).
 */
export function checkInTone(r: ToneInput): CheckInTone {
  if (r.status === "already") return "quiet";
  if (r.birthday) return "birthday";
  if (r.shift === null) return "quiet";
  return r.lateMinutes !== null && r.lateMinutes > 0 ? "late" : "onTime";
}

export type ToneNote = {
  /** Частота, Гц. */
  freq: number;
  /** Начало от момента звука, с. */
  at: number;
  /** Длительность затухания, с. */
  dur: number;
};

export type ToneSpec = { wave: OscillatorType; gain: number; notes: ToneNote[] };

export const CHECK_IN_TONES: Record<CheckInTone, ToneSpec> = {
  // Ля и ми второй октавы вверх — короткий светлый «дзынь».
  onTime: {
    wave: "sine",
    gain: 0.16,
    notes: [
      { freq: 880, at: 0, dur: 0.22 },
      { freq: 1318.51, at: 0.11, dur: 0.45 },
    ],
  },
  // Одна мягкая нота до — без «радости» и без тревоги.
  late: { wave: "triangle", gain: 0.1, notes: [{ freq: 523.25, at: 0, dur: 0.45 }] },
  // Ми, вполголоса.
  quiet: { wave: "sine", gain: 0.05, notes: [{ freq: 659.25, at: 0, dur: 0.3 }] },
  // День рождения: короткие фанфары — до-ми-соль и до второй октавы, ~1 с.
  birthday: {
    wave: "triangle",
    gain: 0.14,
    notes: [
      { freq: 523.25, at: 0, dur: 0.18 },
      { freq: 659.25, at: 0.12, dur: 0.18 },
      { freq: 783.99, at: 0.24, dur: 0.2 },
      { freq: 1046.5, at: 0.4, dur: 0.55 },
    ],
  },
};

type AudioCtor = typeof AudioContext;
let ctx: AudioContext | null = null;

function audioContext(): AudioContext | null {
  if (ctx) return ctx;
  if (typeof window === "undefined") return null;
  const Ctor: AudioCtor | undefined =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
  } catch {
    return null;
  }
  return ctx;
}

/**
 * Разбудить звук на первом нажатии пользователя (политика автозапуска браузеров).
 * Возвращает отписку. Повторный вызов безопасен.
 */
export function unlockCheckInSound(): () => void {
  if (typeof window === "undefined") return () => {};
  const events = ["pointerdown", "keydown", "touchstart"] as const;
  const unlock = () => {
    const c = audioContext();
    if (!c) return;
    if (c.state === "suspended") void c.resume().catch(() => {});
    if (c.state === "running") detach();
  };
  const detach = () => events.forEach((e) => window.removeEventListener(e, unlock, true));
  events.forEach((e) => window.addEventListener(e, unlock, { capture: true, passive: true }));
  return detach;
}

/** Сыграть тон отметки. Без WebAudio или до первого нажатия — тихо, без ошибок. */
export function playCheckInTone(tone: CheckInTone): void {
  const c = audioContext();
  if (!c) return;
  if (c.state === "suspended") void c.resume().catch(() => {});
  if (process.env.NODE_ENV !== "production") console.debug("[check-in-sound]", tone, c.state);
  const spec = CHECK_IN_TONES[tone];
  const t0 = c.currentTime + 0.01;
  try {
    for (const note of spec.notes) {
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = spec.wave;
      osc.frequency.value = note.freq;
      const start = t0 + note.at;
      // Мягкая атака 8 мс и экспоненциальное затухание — без щелчков.
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(spec.gain, start + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + note.dur);
      osc.connect(gain).connect(c.destination);
      osc.start(start);
      osc.stop(start + note.dur + 0.05);
    }
  } catch {
    // Звук — украшение: сбой WebAudio отметку не трогает.
  }
}
