import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// Версия сборки — по git sha коммита (безопасная выкатка, src/lib/deploy/client.ts):
// `generateBuildId` и `NEXT_PUBLIC_BUILD_ID` в коде страницы и `/api/version`.
// Открытая страница сверяет свою версию с сервером и после выкатки
// перезагружается, не теряя черновиков форм. Источник: APP_BUILD_ID (ручная
// сборка, стенд) → SOURCE_COMMIT (Coolify, build-arg) → .git в контексте
// сборки → время сборки. Значение кладём в process.env: воркеры сборки
// перечитывают этот файл и должны получить ту же версию, а не новое время.
function gitHeadSha(): string | null {
  try {
    let gitDir = path.join(process.cwd(), ".git");
    // Рабочая копия git worktree: .git — файл «gitdir: …».
    if (fs.statSync(gitDir).isFile()) {
      gitDir = path.resolve(process.cwd(), fs.readFileSync(gitDir, "utf8").replace(/^gitdir:\s*/, "").trim());
    }
    const commonFile = path.join(gitDir, "commondir");
    const commonDir = fs.existsSync(commonFile)
      ? path.resolve(gitDir, fs.readFileSync(commonFile, "utf8").trim())
      : gitDir;
    let head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
    if (head.startsWith("ref: ")) {
      const ref = head.slice(5).trim();
      const loose = [gitDir, commonDir].map((d) => path.join(d, ref)).find((f) => fs.existsSync(f));
      if (loose) head = fs.readFileSync(loose, "utf8").trim();
      else {
        const packed = fs.readFileSync(path.join(commonDir, "packed-refs"), "utf8");
        head = packed.split("\n").find((line) => line.endsWith(` ${ref}`))?.split(" ")[0] ?? "";
      }
    }
    return /^[0-9a-f]{40}$/.test(head) ? head : null;
  } catch {
    return null;
  }
}
// Наружу (код страницы, `/api/version`, адреса `/_next/static/<id>/`) уходит не
// sha коммита, а непрозрачный токен: короткий SHA-256 от источника. Клиент
// сравнивает токены. Воркеры сборки перечитывают этот файл: APP_BUILD_ID уже
// токен (начинается с «b») — его и берём, не хэшируем повторно.
const BUILD_SOURCE = (
  process.env.APP_BUILD_ID?.trim() ||
  process.env.SOURCE_COMMIT?.trim() ||
  gitHeadSha() ||
  `t${Date.now()}`
).replace(/[^A-Za-z0-9._-]/g, "").slice(0, 64);
const BUILD_ID = /^b[0-9a-f]{20}$/.test(BUILD_SOURCE)
  ? BUILD_SOURCE
  : `b${crypto.createHash("sha256").update(`sheerly-build:${BUILD_SOURCE}`).digest("hex").slice(0, 20)}`;
process.env.APP_BUILD_ID = BUILD_ID;

// Значки BlockNote: редактор базы знаний импортирует их из react-icons
// (заливной набор Remix и др.), а всё приложение — линейный Lucide.
// Подменяем эти модули прослойкой на Lucide (src/lib/knowledge/bn-icons);
// что она закрывает все импортируемые BlockNote имена, проверяет
// bn-icons.test.mts. react-icons больше нигде в приложении не используется.
const BN_ICON_ALIASES = Object.fromEntries(
  ["ri", "md", "tb", "ai"].map((pack) => [
    `react-icons/${pack}`,
    `./src/lib/knowledge/bn-icons/${pack}.ts`,
  ]),
);

// Derive the Supabase storage hostname from the env var
// so images from the self-hosted Supabase instance are allowed.
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://localhost:54321";
const supabaseHostname = new URL(supabaseUrl).hostname;

const nextConfig: NextConfig = {
  generateBuildId: async () => BUILD_ID,
  env: { NEXT_PUBLIC_BUILD_ID: BUILD_ID },
  // Keep the development indicator clear of the sidebar profile control.
  devIndicators: { position: "bottom-right" },
  // Standalone output: self-contained build в `.next/standalone`
  // (server.js + минимальный node_modules). Coolify в логе билда
  // умирал на `exporting layers` (exit 255 — OOM/disk killer
  // финального docker layer'а, после успешного next build). Standalone
  // сокращает финальный image кратно: вместо `COPY .` всего репо +
  // node_modules в runtime layer, нужны только .next/standalone +
  // .next/static + public. Подхватывается и repo Dockerfile (он уже
  // COPY'ит .next/standalone), и nixpacks-auto-сборкой Coolify.
  output: "standalone",
  // Next заменяет адрес петли (127.0.0.1) в Location редиректа из middleware
  // на localhost — для cookie это другой сайт, и стенд на 127.0.0.1 после
  // редиректа терял вход и ключ рабочей станции. Адрес редиректа middleware
  // строит сам (src/lib/http/request-host.ts). Других последствий у флага в
  // App Router нет: он касается только `_next/data` из Pages Router.
  skipMiddlewareUrlNormalize: true,
  turbopack: {
    root: process.cwd(),
    resolveAlias: BN_ICON_ALIASES,
  },
  // `next build` собирается webpack'ом — та же подмена значков.
  webpack(config) {
    config.resolve = config.resolve ?? {};
    config.resolve.alias = {
      ...(config.resolve.alias ?? {}),
      ...Object.fromEntries(
        Object.entries(BN_ICON_ALIASES).map(([from, to]) => [
          from,
          path.join(process.cwd(), to),
        ]),
      ),
    };
    return config;
  },
  // Skip type-check + ESLint во время `next build`. Оба гоняем
  // локально перед push'ем (`pnpm exec tsc --noEmit`, `pnpm lint`).
  // На прод-build они второй раз — а Coolify-контейнер ограничен
  // по памяти и tsc часто OOM-килится (видно в build-логе: build
  // умирает через ~10 сек после `Linting and checking validity of
  // types...`). Без этих флагов deploy неустойчиво ронялся 2-3 раза
  // подряд. Качество кода контролируем pre-push.
  typescript: {
    ignoreBuildErrors: true,
  },
  eslint: {
    ignoreDuringBuilds: true,
  },
  experimental: {
    serverActions: {
      // Next.js server actions имеют дефолт 1 МБ для тела запроса
      // (https://nextjs.org/docs/app/api-reference/functions/server-actions
      //   #size-limitation). KB-аплоады (uploadKbAttachment) — server
      // action, и любой файл >1 МБ молча режется ДО того как доходит
      // до Supabase. Юзер репортил «mp3 5.7 МБ не загружается, ogg/m4a
      // проходят» — те, что прошли, видимо были <1 МБ.
      // Поднимаем до 50 МБ, чтобы совпадало с storage.file_size_limit
      // в supabase/config.toml (50 MiB) и hint'ом в KB-FilePanel.
      bodySizeLimit: "50mb",
    },
  },
  images: {
    // Через оптимизатор идут уменьшенные фото людей (avatarThumbUrl /
    // avatarImageUrl; остальные <Image> — unoptimized). Их адреса
    // неизменяемые: новое фото сотрудника получает новый ?t=, у Glide — новый
    // путь. Поэтому браузер держит копию месяц, а не час (по заголовку
    // исходника). Приватные картинки кэшируются так же долго через
    // /api/media (lib/storage/media.ts).
    minimumCacheTTL: 60 * 60 * 24 * 30,
    remotePatterns: [
      // Self-hosted Supabase storage (production)
      { protocol: "https", hostname: supabaseHostname },
      // Local Supabase dev instance
      { protocol: "http",  hostname: "localhost" },
      { protocol: "http",  hostname: "127.0.0.1" },
      // Common OAuth avatar providers
      { protocol: "https", hostname: "lh3.googleusercontent.com" },
      { protocol: "https", hostname: "avatars.githubusercontent.com" },
      // Фото сотрудников, перенесённые из Glide (avatarThumbUrl уменьшает их
      // через оптимизатор — без этого шаблона он вернёт 400).
      { protocol: "https", hostname: "storage.googleapis.com", pathname: "/glide-prod.appspot.com/**" },
    ],
  },
  async redirects() {
    // 301-redirects from old URLs to the current paths. The block
    // restructure ones come from docs/MERGE_PLAN.md §6 Этап 1; keep them —
    // users still have old bookmarks and in-app links.
    return [
      ...["tasks", "templates"].map((section) => ({
        source: "/schedule",
        has: [{ type: "query" as const, key: "tab", value: section }],
        destination: `/schedule/${section}`,
        permanent: false,
      })),
      // KB: «Аналитика» объединена с «Дашбордом» в один экран.
      // «Дашборд» базы знаний стал «Обзором» (этап 3 редизайна).
      { source: "/knowledge/dashboard",          destination: "/knowledge/overview",           permanent: true },
      { source: "/knowledge/dashboard/:slug*",   destination: "/knowledge/overview/:slug*",    permanent: true },
      { source: "/knowledge/analytics",          destination: "/knowledge/overview",           permanent: true },
      { source: "/knowledge/analytics/:slug*",   destination: "/knowledge/overview/:slug*",    permanent: true },
      // KB: отдельный журнал убран — общий журнал с фильтром раздела.
      { source: "/knowledge/audit",              destination: "/org/audit?sections=kb",        permanent: true },
      // Правила допродаж переехали вкладкой в карточку подразделения.
      { source: "/sales/additional/rules",   destination: "/people/departments", permanent: true },
      // Рабочий экран «Зарплаты» жил под адресом прототипа. Query (?month,
      // ?entry из уведомлений) переносится автоматически.
      { source: "/payroll-concept",          destination: "/people/payroll", permanent: true },
      // Списание и приготовление разошлись по своим разделам «Документов».
      { source: "/stock/acts",               destination: "/documents/writeoffs", permanent: true },
      { source: "/staff",                    destination: "/people/staff",  permanent: true },
      { source: "/staff/:path*",             destination: "/people/staff/:path*", permanent: true },
      { source: "/settings/roles",           destination: "/people/roles",  permanent: true },
      { source: "/settings/roles/:path*",    destination: "/people/roles/:path*",  permanent: true },
      { source: "/settings/venues",          destination: "/org/venues",    permanent: true },
      { source: "/settings/venues/:path*",   destination: "/org/venues/:path*",    permanent: true },
      // Отдельной страницы аккаунта нет: название и часовой пояс — в «Общих настройках».
      { source: "/settings/account",         destination: "/settings/general", permanent: false },
      { source: "/org/account",              destination: "/settings/general", permanent: false },
      { source: "/settings/profile",         destination: "/profile",       permanent: true },
      // Этап 4 Pass 4.3: /inventory/* разведён на /catalog, /documents, /org.
      { source: "/inventory/products",          destination: "/catalog/ingredients",        permanent: true },
      { source: "/inventory/products/:path*",   destination: "/catalog/ingredients/:path*", permanent: true },
      { source: "/inventory/categories",        destination: "/catalog/ingredients",        permanent: true },
      { source: "/inventory/categories/:path*", destination: "/catalog/ingredients",        permanent: true },
      { source: "/inventory/documents",         destination: "/documents/inventory",        permanent: true },
      { source: "/inventory/documents/:path*",  destination: "/documents/inventory/:path*", permanent: true },
      { source: "/inventory/stores",            destination: "/org/stores",                 permanent: true },
      { source: "/inventory/stores/:path*",     destination: "/org/stores/:path*",          permanent: true },
      { source: "/inventory",                   destination: "/documents/inventory",        permanent: true },
      // «Поставки» переехали из «Финансов» в «Документы» как «Приходные накладные».
      { source: "/finance/supplies",            destination: "/documents/supplies",         permanent: true },
      // Создание, архив и карточка операции открываются на странице списка.
      // Перенаправлять из page.tsx нельзя: каркас уже отрисован, React падает с #310,
      // экран пустеет, и страница грузится второй раз. Здесь переход идёт до отрисовки.
      ...["accounts", "counterparties"].flatMap((list) => [
        { source: `/finance/${list}/new`,     destination: `/finance/${list}?create=1`,  permanent: false },
        { source: `/finance/${list}/archive`, destination: `/finance/${list}?archive=1`, permanent: false },
      ]),
      { source: "/finance/recurring/archive",     destination: "/finance/recurring?archive=1",     permanent: false },
      { source: "/finance/categories/archive",    destination: "/finance/categories?archive=1",    permanent: false },
      { source: "/finance/transactions/new",      destination: "/finance/transactions",            permanent: false },
      { source: "/finance/transactions/:id",      destination: "/finance/transactions?id=:id",     permanent: false },
      { source: "/finance/transactions/:id/edit", destination: "/finance/transactions?id=:id",     permanent: false },
      { source: "/org/legal-entities/new",        destination: "/org/legal-entities?create=1",     permanent: false },
      { source: "/people/candidates/archive",     destination: "/people/candidates",               permanent: false },
      // С вкладкой (`?tab=lost`) адрес разбирает сама страница.
      {
        source: "/crm/guests/return",
        missing: [{ type: "query" as const, key: "tab" }],
        destination: "/crm/guests?tab=cooling",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
