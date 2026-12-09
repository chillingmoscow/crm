import type { StationRelease } from "./types.ts";

const release: StationRelease = {
  id: "2026-12-09-save-timeout",
  date: "2026-12-09",
  minor: ["Если связь зависла при сохранении в «Резервах», через 20 секунд появится подсказка, что делать"],
};

export default release;
