import type { StationRelease } from "./types.ts";

const release: StationRelease = {
  id: "2026-12-07-whats-new",
  date: "2026-12-07",
  slides: [
    {
      title: "Теперь здесь будет «Что нового»",
      text: "Когда на станции что-то изменится, после входа по ПИНу появится это окно: что сделали и как этим пользоваться. Пропущенные обновления соберутся вместе. Посмотреть ещё раз — кнопка «Что нового» внизу меню.",
      media: {
        type: "video",
        src: "intro.mp4",
        poster: "poster.webp",
        alt: "Карточки обновлений собираются в одно окно и листаются по очереди",
      },
    },
  ],
};

export default release;
