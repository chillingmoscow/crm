import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import type { Database } from "@/types/database";
import { internalGlobalOptions } from "./internal-url";
import { WS_KEY_COOKIE, parseStationCookie } from "@/lib/workstation/cookie-names";
import {
  PATHNAME_HEADER,
  STATION_HOME,
  STATION_OFFLINE_HEADER,
  STATION_OFFLINE_PAGES,
  isStationPath,
} from "@/lib/workstation/station-paths";
import { sameOriginRedirectUrl } from "@/lib/http/request-host";

/**
 * Редирект на `pathname` того же адреса, по которому пришёл браузер
 * (`sameOriginRedirectUrl`: `request.nextUrl` пишет 127.0.0.1 как localhost).
 */
function redirectTo(request: NextRequest, pathname: string): NextResponse {
  return NextResponse.redirect(sameOriginRedirectUrl(request.nextUrl.clone(), request.headers, pathname));
}

export async function updateSession(request: NextRequest) {
  // Путь страницы для dashboard-layout: на станции он уводит со страниц вне
  // её разделов. Пришедший от браузера заголовок затираем.
  request.headers.set(PATHNAME_HEADER, request.nextUrl.pathname);
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: internalGlobalOptions(),
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options?: CookieOptions }[]) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const { pathname } = request.nextUrl;

  // Define public paths before any auth check to avoid redirect loops
  const publicPaths = [
    "/login",
    "/register",
    "/email-confirmed",
    "/verify-email",
    "/forgot-password",
    "/reset-password",
    "/auth/callback",
    "/auth/confirm",
    "/auth/revoke-email-change",
    "/invite/accept",
    "/set-password",
  ];
  const isPublicPath =
    publicPaths.some((path) => pathname.startsWith(path)) ||
    pathname === "/workstation" ||
    pathname.startsWith("/workstation/");

  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  // Транзиентный, retryable-сбой auth-бэкенда (сетевая ошибка или
  // 502/503/504) → user=null, НО пользователь не разлогинен. КЛЮЧЕВОЕ:
  // ровно для этого класса ошибок @supabase/auth-js НЕ удаляет сессию
  // (`_callRefreshToken`: `if (!isAuthRetryableFetchError) _removeSession()`),
  // поэтому `supabaseResponse` НЕ содержит cookie-удаляющих Set-Cookie,
  // и вернуть его = сохранить сессию. На таких НЕ редиректим на /login:
  // данные всё равно под RLS, сессия восстановится на следующем запросе.
  //
  // ВАЖНО (Codex P1): «голый» 500 сюда НЕ входит — auth-js мапит его в
  // AuthApiError (не retryable) и УЖЕ удаляет cookie внутри getUser().
  // По status>=500 гейтить было нельзя: вернули бы ответ с удалением
  // cookie и всё равно разлогинили. Retryable = только name ===
  // "AuthRetryableFetchError" (сеть/502/503/504). Наш прод-500 на
  // refresh_token лечится на уровне GoTrue (bump версии), не здесь.
  const isTransientAuthFailure =
    !user && userError?.name === "AuthRetryableFetchError";

  // Редиректим на /login ТОЛЬКО когда пользователь ДОСТОВЕРНО не
  // аутентифицирован (нет user и это не транзиентный сбой). При
  // навигации Next prefetch'ит несколько разделов сразу, и
  // параллельные запросы устраивают гонку ротации refresh-токена
  // Supabase SSR — их мы тоже не роняем на /login по transient-ошибке.
  // Браузер рабочей станции обычным входом не работает: без входа — на экран
  // станции (ПИН), а не на форму входа по почте.
  const stationBrowser = parseStationCookie(request.cookies.get(WS_KEY_COOKIE)?.value) !== null;

  if (!user && !isPublicPath && !isTransientAuthFailure) {
    return redirectTo(request, stationBrowser ? "/workstation" : "/login");
  }

  // Форма входа по почте в браузере станции не нужна: туда уводят выход из
  // аккаунта, ссылки и закладки, а станция входит по ПИНу на своём экране.
  if (!user && stationBrowser && !isTransientAuthFailure && (pathname === "/login" || pathname === "/register")) {
    return redirectTo(request, "/workstation");
  }

  // Вход в браузере станции, но не вход станции (закончился рабочий день,
  // «Завершить работу» на другой вкладке, станцию отозвали) — на экран
  // станции, он закроет этот вход. Проверка здесь, а не только в
  // dashboard-layout: layout при переходах внутри приложения заново не
  // выполняется. Ошибка проверки — не повод уводить: решит следующий запрос.
  // Вызов server action (`next-action`) не уводим: ответ-редирект ему не
  // нужен, а рабочие права вне входа станции и так отнимает база.
  if (user && stationBrowser && !isPublicPath && !request.headers.has("next-action")) {
    const { data, error } = await supabase.rpc("workstation_context");
    // Вход станции открывает только её разделы (дизайн §2): с остальных
    // страниц — на «Резервы». Тот же ответ RPC, лишнего запроса нет.
    const target =
      error ? null : data === null ? "/workstation" : isStationPath(pathname) ? null : STATION_HOME;
    if (target) {
      const redirect = redirectTo(request, target);
      // Обновлённые токены сессии не теряем: /workstation закроет её сам.
      for (const cookie of supabaseResponse.cookies.getAll()) redirect.cookies.set(cookie);
      return redirect;
    }
    // Вход станции подтверждён: «Главную» и «Резервы» service worker станции может
    // сохранить для просмотра без интернета (public/sw.js). Без пометки не сохраняет.
    if (!error && data !== null && STATION_OFFLINE_PAGES.includes(pathname)) {
      supabaseResponse.headers.set(STATION_OFFLINE_HEADER, "1");
    }
  }

  if (user && (pathname === "/login" || pathname === "/register")) {
    // Браузер станции — на экран станции: он сам решит, вход ли это станции.
    return redirectTo(request, stationBrowser ? "/workstation" : "/dashboard");
  }

  return supabaseResponse;
}
