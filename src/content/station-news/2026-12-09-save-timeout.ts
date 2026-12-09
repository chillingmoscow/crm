import type { StationRelease } from "./types.ts";

const release: StationRelease = {
  id: "2026-12-09-save-timeout",
  date: "2026-12-09",
  minor: ["Если связь зависла, сохранение в «Резервах» больше не крутится бесконечно: через 20 секунд появится подсказка проверить, записалось ли"],
};

export default release;
