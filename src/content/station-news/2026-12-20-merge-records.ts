import type { StationRelease } from "./types.ts";

const release: StationRelease = {
  id: "2026-12-20-merge-records",
  date: "2026-12-20",
  minor: [
    "Гости не задваиваются: если по кассе их уже посадили, а вы нажали «Пришли» у резерва, записи объединятся сами",
    "Всё же записались дважды — выберите «Объединить записи» в меню стола; удалять вторую запись не нужно",
  ],
};

export default release;
