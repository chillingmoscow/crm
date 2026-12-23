import { readAccess } from "@/lib/supabase/access";
import { redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import { CardAsideProvider } from "@/components/shared/card-layout";
import { CARD_ASIDE_COOKIE } from "@/components/shared/card-layout-cookie";
import {
  getCachedUser,
  getCachedActiveAccountId,
  getCachedPermissions,
  getCachedWorkstationState,
  createClient,
} from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { currentStationSessionId, readStation } from "@/lib/workstation/session";
import { StationPresence } from "@/components/shared/workstation/station-person";
import { WorkstationModeProvider } from "@/components/shared/workstation/workstation-mode";
import { DeployIdentity } from "@/components/shared/deploy-identity";
import { PATHNAME_HEADER, STATION_HOME, isStationPath } from "@/lib/workstation/station-paths";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppSidebar } from "@/components/shared/sidebar";
import { WorkspaceSidebarProvider } from "@/components/shared/workspace-sidebar-provider";
import { KB_MENU_COOKIE } from "@/lib/knowledge/shell";
import { WorkspaceAppearance } from "@/components/shared/workspace-appearance";
import { DashboardTopbar } from "@/components/shared/dashboard-topbar";
import { PushPromptBanner } from "@/components/shared/push-prompt-banner";
import { PUSH_PROMPT_COOKIE, parsePushPrompt } from "@/lib/ui/push-prompt-pref";
import { TableWidthProvider } from "@/components/shared/table/table-width-context";
import { TABLE_WIDTH_COOKIE } from "@/lib/ui/table-width-pref";
import { PageHeaderActionsProvider } from "@/components/shared/page-header-actions";
import { HotkeysDialogProvider } from "@/components/shared/hotkeys-dialog";
import { NativeContextMenuGuard } from "@/components/shared/native-context-menu-guard";
import { PageTransition } from "@/components/shared/page-transition";
import { CommandPaletteProvider } from "@/components/shared/command-palette";
import { KbSearchProvider } from "@/app/(dashboard)/knowledge/_components/kb-search-dialog";
import { ImpersonationBanner } from "@/components/shared/impersonation-banner";
import { readActiveImpersonation } from "@/lib/impersonation/session";
import { syncPendingInvitationsForUser } from "@/lib/people/invitations/sync-pending";
import { countInbox } from "@/lib/finance/recurring";
import { countCertificateAlerts } from "@/lib/finance/certificates-actions";
import { countActsInWork } from "@/lib/inventory/acts-in-work";
import { countPendingActs } from "@/lib/stock/acts/pending-counts";
import { enabledHomeBlocks } from "@/lib/workstation/home-blocks";
import { stationTipFeatures } from "@/lib/workstation/tips";
import { loadTelegramGate } from "@/lib/telegram-login/gate-state";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // getCachedUser deduplicates the Supabase Auth API call across this render tree
  // (layout + all child pages get the same user object from React cache)
  const [user, supabase] = await Promise.all([
    getCachedUser(),
    createClient(),
  ]);
  // Браузер станции без входа — на экран станции (ПИН), а не на форму входа
  // по почте: так бывает, когда «Завершить работу» перерисовывает страницу.
  if (!user) redirect((await readStation()) ? "/workstation" : "/login");

  // Рабочая станция. Server Component cookie не пишет, поэтому здесь только
  // решаем, куда уйти; закрывают входы /workstation и база.
  // Ошибка проверки — не повод решать: исправный вход не закрываем.
  // profile + venues + вход станции параллельно — один круг до базы.
  // База не ответила — исключение (экран «Нет связи с сервером»), а не «профиля
  // нет»: иначе сотрудник попадал бы в создание аккаунта.
  const [stationState, stationKey, profile, venues] = await Promise.all([
    getCachedWorkstationState(),
    readStation(),
    readAccess(() =>
      supabase
        .from("profiles")
        .select("first_name, last_name, active_venue_id, avatar_url")
        .eq("id", user.id)
        .maybeSingle(),
    ) as Promise<{
      first_name: string | null;
      last_name: string | null;
      active_venue_id: string | null;
      avatar_url: string | null;
    } | null>,
    readAccess(() => supabase.rpc("get_user_venues")),
  ]);
  if (stationKey && stationState.kind === "none") {
    // Браузер станции, а вход не станции (прошёл рабочий день, вход по почте,
    // запись закрыта) — станция обычным входом не работает. Экран станции
    // закроет этот вход и попросит ПИН.
    redirect("/workstation");
  }
  if (
    stationState.kind === "station" &&
    (!stationKey || stationKey.stationId !== stationState.context.stationId)
  ) {
    // Вход станции без её ключа — его унесли в другой браузер (дизайн §2):
    // база закрывает вход и блокирует станцию.
    if (await flagForeignStationSession()) redirect("/login");
    return <StationSessionElsewhere />;
  }
  const workstation = stationState.kind === "station" ? stationState.context : null;
  if (workstation) {
    // На станции только её разделы (дизайн §2). Путь кладёт middleware;
    // переходы внутри приложения layout не перезапускают — их уводит
    // middleware, а права всё равно режет база.
    const pathname = (await headers()).get(PATHNAME_HEADER);
    if (pathname && !isStationPath(pathname)) redirect(STATION_HOME);
  }

  // На станции заведение — заведение станции, а не выбранное в профиле
  // (профиль общий с телефоном сотрудника). Так же считает и база.
  let activeVenueId = workstation?.venueId ?? profile?.active_venue_id ?? null;

  // Safety net: sync pending invitations only for users without an active venue.
  if (!activeVenueId) {
    await syncPendingInvitationsForUser({ userId: user.id, email: user.email });

    // After syncing invitations, try to resolve an active venue immediately to avoid
    // rendering dashboard shell and then redirecting in nested pages.
    const membership = (await readAccess(() =>
      supabase
        .from("user_venue_roles")
        .select("venue_id")
        .eq("user_id", user.id)
        .eq("status", "active")
        .limit(1)
        .maybeSingle(),
    )) as { venue_id: string } | null;

    if (membership?.venue_id) {
      await supabase
        .from("profiles")
        .update({ active_venue_id: membership.venue_id })
        .eq("id", user.id);
      activeVenueId = membership.venue_id;
    }
  }

  if (!activeVenueId) {
    redirect("/onboarding");
  }

  const userName =
    [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") ||
    user.email?.split("@")[0] ||
    "Пользователь";

  const venueList = (venues ?? []) as {
    venue_id: string;
    venue_name: string;
    venue_type: string | null;
    role_code: string;
    role_name: string;
  }[];

  // Role code + human-readable name for the currently active venue
  const activeVenue = venueList.find((v) => v.venue_id === activeVenueId);
  const activeRoleCode = activeVenue?.role_code ?? null;
  const activeRoleName = activeVenue?.role_name ?? null;

  // Account name + список permission'ов + счётчик "событий по сотрудникам"
  // параллельно. Permissions нужны для permission-based фильтрации
  // sidebar'а (см. AppSidebar → userPermissions prop). staffAttention —
  // количество сотрудников venue с активным событием (ДР в ближайшие
  // 7 дней / медкнижка ≤30 дн.), рендерится бейджем на пункте
  // «Сотрудники». Cached-обёртки гарантируют что user/account RPC
  // вызываются ровно один раз на RSC-дерево.
  // count_venue_staff_attention — миграция 144, RPC ещё не в типах БД.
  // Каст через unknown — следующая регенерация database.ts уберёт его.
  const supabaseUntyped = supabase as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown }>;
  };
  const [accountId, userPermissions, attentionRes, candidateCountRes, inboxCount, certificateAlertCount, actsInWorkCount, pendingActCounts, telegramGate] = await Promise.all([
    getCachedActiveAccountId(),
    getCachedPermissions(),
    supabaseUntyped.rpc("count_venue_staff_attention", { p_venue_id: activeVenueId }),
    supabaseUntyped.rpc("candidate_new_count", {}),
    // Бейдж «На разбор» — только тем, кто может разобрать платёж.
    getCachedPermissions().then((codes) =>
      codes.includes("finance.view_transactions") && codes.includes("finance.create_transaction")
        ? countInbox().catch(() => 0)
        : 0,
    ),
    // Бейдж «Контрагенты»: истекающие и просроченные сертификаты.
    getCachedPermissions().then((codes) =>
      codes.includes("finance.view_counterparties") ? countCertificateAlerts().catch(() => 0) : 0,
    ),
    // Бейдж «Акты инвентаризации»: акты заведения в работе (права — внутри).
    countActsInWork(activeVenueId).catch(() => 0),
    // Бейджи «Акты списаний», «…приготовлений», «…переработки»: ждут проведения (права — внутри).
    countPendingActs(activeVenueId).catch(() => undefined),
    // Здесь, а не раньше: роли по приглашению к этому месту уже выданы.
    loadTelegramGate(user.id),
  ]);
  // «Требовать подключение Telegram»: без него — только экран подключения.
  if (telegramGate.clientId) redirect("/connect-telegram");

  let accountName: string | null = null;
  // KB-поиск (Cmd+K) поднят на dashboard-layout, чтобы работать из
  // любого раздела. aiAskEnabled — та же логика, что была в
  // knowledge/layout: kb.ask_ai в правах + accounts.ai_enabled.
  let aiAskEnabled = false;
  if (accountId) {
    const { data: account } = await supabase
      .from("accounts")
      .select("name, ai_enabled")
      .eq("id", accountId)
      .maybeSingle();
    accountName = account?.name ?? null;
    aiAskEnabled =
      userPermissions.includes("kb.ask_ai") && Boolean(account?.ai_enabled);
  }
  // RPC возвращает int; на ошибке/null трактуем как 0 (бейдж не рисуем).
  const staffAttentionCount =
    typeof attentionRes?.data === "number" && attentionRes.data > 0
      ? attentionRes.data
      : 0;

  // Восстановим состояние main-сайдбара (открыт/свёрнут) из cookie
  // `sidebar_state`, который WorkspaceSidebarProvider пишет на каждый toggle
  // вне базы знаний.
  // Без SSR-чтения после reload'а сайдбар каждый раз возвращался в
  // expanded (default), даже если юзер свернул его.
  const cookieStore = await cookies();
  const sidebarStateCookie = cookieStore.get("sidebar_state")?.value;
  const sidebarDefaultOpen = sidebarStateCookie !== "false";

  // KB-сайдбар скрыт/виден — состояние пишется кликом на иконку «База
  // знаний» в main-сайдбаре когда юзер уже на /knowledge (см.
  // KbNavLink + kb-sidebar-visibility-store). Читаем его и здесь
  // (помимо knowledge/layout), чтобы main-сайдбар на любом маршруте
  // мог отрендерить иконку в правильном цвете без post-hydration
  // flicker'а (Codex P2 на PR #129).
  const kbSidebarHidden = cookieStore.get("kb_sidebar_hidden")?.value === "true";
  // Ширины таблиц с прошлого захода и решение о баннере уведомлений —
  // чтобы страница сразу рисовалась такой, какой станет после загрузки.
  const tableWidths = cookieStore.get(TABLE_WIDTH_COOKIE)?.value;
  const pushPrompt = parsePushPrompt(cookieStore.get(PUSH_PROMPT_COOKIE)?.value);

  // Режим «смотрю за другого пользователя» (см. src/lib/impersonation).
  // readActiveImpersonation сверяет билет и с пользователем, и с
  // session_id: билет, переживший выход из аккаунта, до баннера не дойдёт.
  const activeImpersonation = await readActiveImpersonation();
  const topBarOffset = !workstation && activeImpersonation ? 49 : 0;
  // Станция: где мы и кто вошёл — в шапке и подвале меню (на телефоне ещё и
  // в верхней панели), полосы сверху нет.
  // Подсказки «А вы знали?» про блоки главной и действия по праву — только когда блок
  // включён для заведения и право есть. Сбой чтения настройки — блоки по умолчанию.
  const stationBlocks = workstation
    ? await supabase.rpc("station_home_blocks", {}).then(
        ({ data, error }) => enabledHomeBlocks(error ? null : data),
        () => enabledHomeBlocks(null),
      )
    : [];
  const workstationInfo = workstation
    ? {
        tipFeatures: stationTipFeatures(stationBlocks, userPermissions),
        venueId: workstation.venueId,
        hallAlerts: {
          view: userPermissions.includes("crm.view_reservations"),
          ack: userPermissions.includes("crm.manage_reservations"),
        },
        stationName: workstation.stationName,
        venueName: workstation.venueName,
        userName: workstation.userName || userName,
        avatarUrl: profile?.avatar_url ?? null,
        userId: user.id,
        remindTelegram: telegramGate.remindOnStation,
      }
    : null;

  return (
    // delayDuration=500 — задержка перед показом, чтобы tooltip не
    // выскакивал моментально при beit-курсорах и случайных проходах.
    // Должно совпадать с вложенным TooltipProvider в SidebarProvider
    // (components/ui/sidebar.tsx), иначе значение оттуда перекрывает это.
    <WorkspaceAppearance>
    {/* Раньше страницы: формы с черновиком выкатки знают, чей он (src/lib/deploy/client.ts). */}
    <DeployIdentity userId={user.id} venueId={activeVenueId} station={!!workstation} />
    <WorkstationModeProvider value={workstationInfo}>
    <CardAsideProvider initialHidden={cookieStore.get(CARD_ASIDE_COOKIE)?.value === "1"}>
    <TooltipProvider delayDuration={500} skipDelayDuration={500}>
    <WorkspaceSidebarProvider
      appDefaultOpen={sidebarDefaultOpen}
      // В базе знаний меню по умолчанию свёрнуто; развёрнутое там
      // запоминается отдельно (src/lib/knowledge/shell.ts).
      kbDefaultOpen={cookieStore.get(KB_MENU_COOKIE)?.value === "true"}
      // Баннер режима просмотра — fixed, поэтому из потока он выпадает и
      // накрыл бы верх сайдбара и контента. Освобождаем ему место отступом
      // на всём враппере; box-border оставляет общую высоту равной экрану.
      className={topBarOffset ? "pt-[var(--impersonation-offset)]" : undefined}
      style={
        topBarOffset
          ? ({ "--impersonation-offset": `${topBarOffset}px` } as React.CSSProperties)
          : undefined
      }
    >
      {workstation && <StationPresence />}
      {!workstation && activeImpersonation && (
        <ImpersonationBanner
          targetName={userName}
          roleName={activeRoleName}
          venueName={activeVenue?.venue_name ?? null}
        />
      )}
      <AppSidebar
        userName={userName}
        userEmail={user.email ?? ""}
        userAvatarUrl={profile?.avatar_url ?? null}
        venues={venueList}
        activeVenueId={activeVenueId}
        activeRoleCode={activeRoleCode}
        activeRoleName={activeRoleName}
        accountName={accountName}
        userPermissions={userPermissions}
        staffAttentionCount={staffAttentionCount}
        candidateAccountId={accountId}
        newCandidatesCount={typeof candidateCountRes?.data === "number" ? candidateCountRes.data : 0}
        inboxCount={inboxCount}
        certificateAlertCount={certificateAlertCount}
        actsInWorkCount={actsInWorkCount}
        pendingActCounts={pendingActCounts}
        kbSidebarHidden={kbSidebarHidden}
        isImpersonating={Boolean(activeImpersonation)}
        workstation={Boolean(workstation)}
      />
      {/* min-w-0: SidebarInset и вложенный <main> — флекс-элементы с
          дефолтным min-width:auto. Без этого широкий потомок (напр. таблица
          итогов с горизонтальным скроллом) распирает контент шире вьюпорта →
          справа появляется «белая полоса» (страница скроллится по
          горизонтали). overflow-x-clip — страховка от любого случайного
          горизонтального переполнения; clip (в отличие от hidden/auto) не
          создаёт scroll-контейнер, поэтому sticky-шапки таблиц продолжают
          липнуть к верху страницы. */}
      <SidebarInset className="min-w-0">
        <KbSearchProvider aiAskEnabled={aiAskEnabled}>
          <PageHeaderActionsProvider>
            {/* Top bar: [trigger | breadcrumb] … [actions | bell].
                На /knowledge скрывается — KB рендерит собственный topbar
                (см. components/shared/dashboard-topbar.tsx). */}
            {/* Станция — общий компьютер: уведомления вошедшего сюда не подписываем. */}
            {!activeImpersonation && !workstation && <PushPromptBanner initial={pushPrompt} />}
            <DashboardTopbar />
            <CommandPaletteProvider
              userPermissions={userPermissions}
              activeRoleCode={activeRoleCode}
              workstation={Boolean(workstation)}
            />
            <TableWidthProvider value={tableWidths}>
              <PageTransition className="flex min-w-0 flex-1 flex-col overflow-x-clip">{children}</PageTransition>
            </TableWidthProvider>
          </PageHeaderActionsProvider>
        </KbSearchProvider>
        <HotkeysDialogProvider />
        <NativeContextMenuGuard />
      </SidebarInset>
    </WorkspaceSidebarProvider>
    </TooltipProvider>
    </CardAsideProvider>
    </WorkstationModeProvider>
    </WorkspaceAppearance>
  );
}

/** Отметить вход станции, открытый без ключа станции. `false` — не удалось. */
async function flagForeignStationSession(): Promise<boolean> {
  const sessionId = await currentStationSessionId();
  if (!sessionId) return false;
  try {
    const { error } = await createAdminClient().rpc("workstation_flag_foreign", { p_session: sessionId });
    if (error) console.error("workstation_flag_foreign", error.code, error.message);
    return !error;
  } catch (error) {
    console.error("workstation_flag_foreign", error instanceof Error ? error.message : error);
    return false;
  }
}

/**
 * Вход станции в чужом браузере, а отметить его в базе не вышло: данные не
 * показываем. На /login не уводим — живой вход вернул бы оттуда сюда же.
 */
function StationSessionElsewhere() {
  return (
    <main className="flex min-h-svh items-center justify-center bg-background p-6">
      <div className="max-w-sm text-center">
        <h1 className="text-xl font-semibold">Вход рабочей станции</h1>
        <p className="mt-2 text-[13px] text-muted-foreground">
          Этот вход открыт на рабочей станции заведения и здесь не работает. Обновите страницу
        </p>
      </div>
    </main>
  );
}
