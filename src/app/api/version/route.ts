/**
 * Версия сборки на сервере — для сверки с открытой страницей (безопасная
 * выкатка, src/lib/deploy/client.ts). Без входа (middleware не трогает
 * `/api/*`) и без кэша: ответ — `{ "build": "<токен сборки>" }`. Токен —
 * непрозрачный хэш коммита (next.config), сам sha наружу не уходит; клиент
 * только сравнивает токены.
 */
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(
    { build: process.env.NEXT_PUBLIC_BUILD_ID ?? null },
    { headers: { "Cache-Control": "no-store, max-age=0" } },
  );
}
