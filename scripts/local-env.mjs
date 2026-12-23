// Настройки ЛОКАЛЬНОГО Supabase для проверок, которым нужна база. Сначала окружение
// (`node --env-file=<файл> …`), затем .env.local в корне. К нелокальному адресу проверка не
// подключается: часть из них пишет в базу временные записи.
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

const LOCAL = ["localhost", "127.0.0.1", "[::1]"];
const stop = (text) => {
  console.error(text);
  process.exit(2);
};

export function assertLocal(url) {
  if (!URL.canParse(url) || !LOCAL.includes(new URL(url).hostname))
    stop(`Проверка работает только с локальным стендом, а адрес — ${url}`);
}

export function localEnv() {
  const file = new URL("../.env.local", import.meta.url);
  const env = { ...(existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {}), ...process.env };
  const missing = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"].filter(
    (name) => !env[name],
  );
  if (missing.length)
    stop(
      `Нужен локальный Supabase: не заданы ${missing.join(", ")}.\n` +
        "Запустите `pnpm db:start` и заполните .env.local (образец — .env.local.example) " +
        "или передайте файл: node --env-file=<файл> scripts/…",
    );
  assertLocal(env.NEXT_PUBLIC_SUPABASE_URL);
  return env;
}
