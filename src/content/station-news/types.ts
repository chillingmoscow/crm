/**
 * Обновление рабочей станции для окна «Что нового» (дизайн
 * docs/superpowers/specs/2026-12-03-station-whats-new-design.md). Один файл —
 * одно обновление. Репозиторий публичный, файлы `public/` открываются без
 * входа: на снимках только выдуманные гости и сотрудники.
 */
export type StationMedia =
  /** WebP 1280×800, до 200 КБ; `src` — имя файла в `public/station-news/<id>/`. */
  | { type: "image"; src: string; alt: string }
  /** MP4 (H.264) без звука, до 15 с и 1,5 МБ; `poster` — WebP-заставка. */
  | { type: "video"; src: string; poster: string; alt: string };

/** Заметное изменение показывается только с картинкой или анимацией; без них — строкой в `minor`. */
export type StationSlide = { title: string; text: string; media: StationMedia };

export type StationRelease = {
  /** Имя файла без `.ts`: `ГГГГ-ММ-ДД-коротко`. После выхода не меняется. */
  id: string;
  /** Предполагаемый день выкатки, `ГГГГ-ММ-ДД` (совпадает с началом id). */
  date: string;
  /** Заметные изменения — по слайду. */
  slides?: StationSlide[];
  /** Мелочи — строками на общий слайд «Ещё поправили». */
  minor?: string[];
};
