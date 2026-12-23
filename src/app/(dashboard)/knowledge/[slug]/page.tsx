import Link from "next/link";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { FileX, ShieldAlert } from "lucide-react";

import { createClient, getCachedActiveAccountId, getCachedPermissions } from "@/lib/supabase/server";
import { getKbPageBySlugCached } from "@/lib/knowledge/page-by-slug";
import {
  getDeletedKbPageBySlug,
  getKbPageViewData,
  resolveKbMentionTargets,
} from "@/lib/knowledge/pages";
import { extractBacklinks } from "@/lib/knowledge/backlinks";
import { isUnavailableNotionPage } from "@/lib/knowledge/notion-unavailable";
import { EmptyState } from "@/components/ui/empty-state";
import { getKbTreeRows } from "@/lib/knowledge/tree";
import { kbCrumbs } from "@/lib/knowledge/shell";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { PageFrame } from "@/components/shared/page-frame";
import { PageHeaderActions } from "@/components/shared/page-header-actions";
import { KbDeletedPageBanner } from "@/app/(dashboard)/knowledge/_components/kb-deleted-page-banner";
import { KbPageEditor } from "@/app/(dashboard)/knowledge/_components/kb-page-editor";
import { KbBacklinks } from "@/app/(dashboard)/knowledge/_components/kb-backlinks";
import { KbChildrenList } from "@/app/(dashboard)/knowledge/_components/kb-children-list";
import { KbRequiredReadingBanner } from "@/app/(dashboard)/knowledge/_components/kb-required-reading-banner";
import { KbPageMenu } from "@/app/(dashboard)/knowledge/_components/kb-page-menu";
import { KbFavoriteToggle } from "@/app/(dashboard)/knowledge/_components/kb-favorite-toggle";
import { EntityInfoPopover } from "@/components/shared/entity-info-popover";
import { KbLockHeaderChip } from "@/app/(dashboard)/knowledge/_components/kb-lock-header-chip";
import {
  getKbMyActiveSeconds,
  getKbRequiredReadingOverview,
} from "@/lib/knowledge/required-reading";
import { estimateReadingMinutes } from "@/lib/knowledge/reading-time";
import { getActiveAccountTimezone } from "@/lib/settings/account";
import { loadKbPageCommentsInitial } from "@/lib/knowledge/page-comments-initial";
import { kbPropertiesSchema } from "@/lib/knowledge/schemas";
import type {
  KbBlock,
  KbPageRow,
  KbPageTreeRow,
  KbProperty,
} from "@/types/knowledge";

interface PageProps {
  params: Promise<{ slug: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const { row } = await getKbPageBySlugCached(slug);
  return { title: row?.title?.trim() || "База знаний" };
}

export default async function KbPageView({ params }: PageProps) {
  const { slug } = await params;
  const { row, error } = await getKbPageBySlugCached(slug);
  if (error) notFound();
  if (!row) {
    // Notion-style: страница из корзины не 404-ит, а открывается
    // read-only с баннером. getDeletedKbPageBySlug RLS-гейтится на
    // `kb.delete_pages` — рядовой сотрудник получит null.
    const { row: deletedRow } = await getDeletedKbPageBySlug(slug);
    if (deletedRow) return <DeletedKbPageView row={deletedRow} />;

    // deletedRow=null — две причины неразличимы по RLS: (а) slug не
    // существует; (б) страница в корзине, но нет `kb.delete_pages`.
    // Привилегированная boolean-проверка (контент не утекает): если
    // удалённая страница реально есть — показываем «нет прав» вместо
    // 404 (404 выглядит как поломка). Иначе — честный notFound().
    const sb = await createClient();
    const { data: deletedExists } = await sb.rpc(
      "kb_deleted_page_slug_exists",
      { p_slug: slug },
    );
    if (deletedExists) return <DeletedPageAccessDenied />;
    notFound();
  }

  if (isUnavailableNotionPage(row)) {
    return (
      <>
        <Breadcrumbs items={kbCrumbs([{ slug: row.slug, title: row.title }])} />
        <PageFrame>
          <EmptyState
            icon={FileX}
            title="Материал недоступен"
            description="При переносе из Notion не удалось получить содержимое этой страницы"
          />
        </PageFrame>
      </>
    );
  }

  // Auth context for permission gating. RLS on the row already ran;
  // these RPCs are advisory — the editor disables itself when canEdit
  // is false and the «Удалить» button hides when canDelete is false.
  const supabase = await createClient();

  // Current user — нужен заранее, чтобы включить его id в profileIds
  // (для аватарки в comment-композере) ещё до основного Promise.all.
  const { data: currentUserData } = await supabase.auth.getUser();
  const currentUserId = currentUserData.user?.id ?? null;

  const lastEditorId = row.updated_by ?? row.created_by;
  const profileIds = Array.from(
    new Set(
      [row.created_by, row.updated_by, row.locked_by, currentUserId].filter(
        (id): id is string => !!id,
      ),
    ),
  );

  // Pre-compute mentionSlugs из row.content — `extractBacklinks` чисто
  // in-memory, не требует await. Раньше resolveKbMentionTargets ждал
  // основной Promise.all → дополнительный последовательный RTT. Сейчас
  // он стартует параллельно с остальными запросами (data-deps только на
  // `row`, которая уже загружена). Same logic for `accounts.ai_enabled`:
  // раньше запрашивалось отдельно после Promise.all (с зависимостью от
  // permissions+activeAccountId), теперь — внутри inline-IIFE, который
  // дожидается двух уже-pending promises (RPC резолвится один раз — JS
  // promises memoized).
  const contentBlocks = (row.content as unknown as KbBlock[]) ?? [];
  const { slugs: mentionSlugs } = extractBacklinks(contentBlocks);

  // Консолидированный путь — kb_get_page_view_data RPC (миграция 108)
  // объединяет 4 query (favorited + read-status (3 internal!) +
  // breadcrumbs + backlinks) в один round-trip. Pool footprint per
  // page-nav: 6+ → 1 для view-data. Promise.all ужался с 10 до 7 promises.
  //
  // getCachedPermissions / getCachedActiveAccountId — React cache() обёртки:
  // layout уже вызвал эти RPC, дочерняя страница получает тот же результат
  // без повторного DB-хита (деduplication в рамках одного RSC-дерева).
  //
  // История: первая попытка (#163) откатывалась #164 в подозрении на
  // регрессию, но реальная регрессия (incident 2026-05-07) была в
  // kb_threads write-back loop (см. миграцию 109). К RPC отношения не
  // имела. После фиксов loop'а возврат к consolidated пути безопасен.
  const [
    permissionCodes,
    activeAccountId,
    { data: pageViewData },
    { rows: allPages },
    { data: profiles },
    mentionResolution,
    aiSlashEnabledResolved,
  ] = await Promise.all([
    getCachedPermissions(),
    getCachedActiveAccountId(),
    getKbPageViewData(row.id),
    getKbTreeRows(),
    profileIds.length > 0
      ? supabase
          .from("profiles")
          .select("id, first_name, last_name, avatar_url")
          .in("id", profileIds)
      : Promise.resolve({ data: [] as { id: string; first_name: string | null; last_name: string | null; avatar_url: string | null }[] }),
    resolveKbMentionTargets(mentionSlugs),
    (async () => {
      const [perms, accId] = await Promise.all([
        getCachedPermissions(),
        getCachedActiveAccountId(),
      ]);
      if (!new Set(perms).has("kb.use_ai") || !accId) return false;
      const { data: accountRow } = await supabase
        .from("accounts")
        .select("ai_enabled")
        .eq("id", accId)
        .maybeSingle();
      return Boolean(accountRow?.ai_enabled);
    })(),
  ]);

  // Деструктурируем pageViewData в shape совместимый со старым downstream
  // кодом (banner / menu / breadcrumb компоненты не меняются). Если RPC
  // упал — fallback safe defaults; getKbPageBySlug выше бы redirect'нул
  // на notFound() если бы row была недоступна, поэтому failure тут —
  // редкий edge-case (timeout / DB error).
  const favorited = pageViewData?.favorited ?? false;
  const readStatus = {
    required: pageViewData?.required_reading ?? false,
    myReadAt: pageViewData?.my_read_at ?? null,
    needsReread: pageViewData?.needs_reread ?? false,
  };
  // Накопленное активное время текущего юзера на странице — нужно
  // только для read-gate на ещё-не-подтверждённой обязательной
  // странице (иначе лишний RPC). Read-gate стартует с этого значения,
  // а не с нуля — повторный заход / обновление страницы не требуют
  // вычитывать порог заново.
  //
  // Руководителю с правом обязательного чтения — «Прочитали N из M» на
  // плашке (вместо пункта «Кто прочитал» в меню ⋯). Оба запроса зависят
  // только от readStatus — идут параллельно.
  const [accumulatedActiveSeconds, readingStats, accountTimeZone, initialComments] = await Promise.all([
    readStatus.required && !readStatus.myReadAt
      ? getKbMyActiveSeconds(row.id)
      : Promise.resolve(0),
    readStatus.required && permissionCodes.includes("kb.manage_required_reading")
      ? // Ошибка сводки пишется в лог сервера; без неё плашка остаётся
        // рабочей, ссылка «Кто прочитал» видна по праву.
        getKbRequiredReadingOverview(row.id).then(([page]) =>
          page
            ? {
                read: page.readCount,
                total: page.total,
                changedAfterRead: page.changedAfterRead,
                // staleCount уже без самого руководителя: себе уведомлений
                // нет, но его прочтение старой версии тоже сбросится.
                staleOthers: page.staleCount,
                selfStale: page.viewerStale,
              }
            : null,
        )
      : Promise.resolve(null),
    // Дата «Прочитано 27 ноября» — в поясе аккаунта и на сервере, и в
    // браузере, иначе ночная отметка давала разную дату и ошибку гидратации.
    readStatus.required ? getActiveAccountTimezone() : Promise.resolve(undefined),
    // Обсуждение стоит над текстом — приходит вместе со страницей, чтобы
    // текст не сдвигался, когда браузер догрузит комментарии.
    loadKbPageCommentsInitial(row.id),
  ]);

  const chain = pageViewData?.breadcrumbs ?? [];
  const backlinkRows = pageViewData?.backlinks ?? [];
  const permissions = new Set(permissionCodes);
  const hasEditAny = permissions.has("kb.edit_any_page");
  const hasEditOwn = permissions.has("kb.edit_own_pages");
  const hasDelete = permissions.has("kb.delete_pages");
  const hasCreate = permissions.has("kb.create_pages");
  const hasExport = permissions.has("kb.export_pages");
  const hasImportPages = permissions.has("kb.import_pages");
  const hasManageTemplates = permissions.has("kb.manage_templates");
  const hasUseAi = permissions.has("kb.use_ai");
  const hasComment = permissions.has("kb.comment_pages");
  const hasManageRequiredReading = permissions.has("kb.manage_required_reading");
  const hasLockPages = permissions.has("kb.lock_pages");
  const hasViewAnalytics = permissions.has("kb.view_analytics");
  const hasViewVersionHistory = permissions.has("kb.view_version_history");

  // Базовая edit-permission. Lock-state ограничивает её отдельно ниже:
  // canEditEffective = canEdit && (!locked || canLock).
  const canEditBase =
    hasEditAny ||
    (hasEditOwn && row.created_by === currentUserId);
  const canDelete = hasDelete;
  const canDuplicate = hasCreate;
  const canExport = hasExport;
  // KB-import — отдельный permission `kb.import_pages` (миграция 069),
  // НЕ совпадает с create_pages: в дефолтной матрице у hostess/waiter
  // есть create, но НЕ import (см. import.ts gate, kb-tree-nav.tsx —
  // там Import тоже скрывается отдельно). Без отдельного gate'а юзер
  // видел бы пункт «Импорт» в меню и упирался бы только в server-error
  // (Codex P2 на PR #111).
  const canImport = hasImportPages;
  const canManageTemplates = hasManageTemplates;
  const canManageRequiredReading = hasManageRequiredReading;
  const canLock = hasLockPages;
  const canViewAnalytics = hasViewAnalytics;

  // Effective edit-permission: если страница глобально заблокирована —
  // editor открывается read-only, но юзер с edit-правом может включить
  // локальный Notion-style режим «Редактировать» без записи в БД.
  // KbPageEditor + KbPageMenu принимают `canEditBase` + `initialLocked`
  // отдельно и считают effective сами через page-state-overrides-store.
  const isLocked = row.locked_at !== null;

  // AI slash-команды: двойной gate. UI-уровень — чтобы не показывать
  // /ai-айтемы в slash-меню если account отключил AI или у юзера
  // нет права. Server-action runKbAiCommand перепроверит.
  // Резолв ai_enabled параллелен с основным Promise.all выше (см. inline
  // IIFE) — раньше это был отдельный последовательный roundtrip.
  // hasUseAi проверка дублируется внутри IIFE; финальный gate здесь
  // тоже учитывает hasUseAi на случай если в будущем IIFE поменяет
  // семантику.
  const aiSlashEnabled = hasUseAi && Boolean(aiSlashEnabledResolved);
  // Total descendants — нужно для текста подтверждения удаления
  // (cascade soft-delete заберёт всю ветку, не только direct children).
  const descendantsCount = countDescendants(allPages, row.id);

  // Резолвим, какие kbPageMention chip'ы в текущем content ведут на
  // удалённые страницы — они рендерятся как disabled chip'ы (страница
  // в корзине / hard-delete / импорт из чужого аккаунта). Без этого
  // admin'ы с kb.delete_pages могли клик'нуть на chip и попасть в
  // notFound() (после фильтра deleted_at в getKbPageBySlug).
  //
  // Передаём ОБА множества (`checked` + `deleted`), а не просто
  // «живых». Render-логика негативная: chip перечёркивается ТОЛЬКО
  // когда его slug есть в `deleted`. Slug, отсутствующий в `checked`
  // (= свежевставленный пользователем через `@`-меню уже после
  // SSR-фетча — тогда содержимое row.content его ещё не содержало),
  // считается доступным по умолчанию. Иначе только что добавленный
  // mention автоматически рендерился бы как deleted (Codex bug
  // #100-followup).
  // contentBlocks + mentionSlugs уже посчитаны выше до Promise.all,
  // resolveKbMentionTargets резолвит параллельно с остальными запросами.
  // properties — zod-валидация чтобы кривые/старые записи не сломали
  // UI; невалидные просто отдаём как пустой массив.
  const propertiesParsed = kbPropertiesSchema.safeParse(
    (row as unknown as { properties?: unknown }).properties ?? [],
  );
  const initialProperties: KbProperty[] = propertiesParsed.success
    ? propertiesParsed.data
    : [];
  const {
    checked: checkedMentionSlugs,
    deleted: deletedMentionSlugs,
    trashed: trashedMentionSlugs,
  } = mentionResolution;


  // Profile lookup для KbPageMenu — footer + «О странице» dialog
  // (full audit info: id / created / author / updated / editor) +
  // currentUserProfile для аватарки в comment-композере.
  type ProfileEntry = { name: string; avatarUrl: string | null };
  const profilesById = new Map<string, ProfileEntry>();
  for (const p of profiles ?? []) {
    const parts = [p.first_name, p.last_name].filter(Boolean) as string[];
    profilesById.set(p.id, {
      name: parts.length > 0 ? parts.join(" ") : "—",
      avatarUrl: p.avatar_url ?? null,
    });
  }
  const createdByEntry = row.created_by
    ? profilesById.get(row.created_by) ?? null
    : null;
  const createdByName = createdByEntry?.name ?? null;
  const createdByAvatarUrl = createdByEntry?.avatarUrl ?? null;
  const updatedByEntry = row.updated_by
    ? profilesById.get(row.updated_by) ?? null
    : lastEditorId
      ? profilesById.get(lastEditorId) ?? null
      : null;
  const updatedByName = updatedByEntry?.name ?? null;

  // Current user — для аватарки и имени в comment-композере.
  const currentUserProfile = currentUserId
    ? profilesById.get(currentUserId) ?? null
    : null;

  return (
    <div className="flex-1 flex flex-col">
      {/* Top-bar slots (теперь отрисовываются в KB-собственном header'е,
          см. knowledge/layout.tsx). Левая часть — breadcrumb back-link,
          правая — version history, delete, info popover. */}
      <Breadcrumbs
        items={kbCrumbs(chain.length > 0 ? chain : [{ slug: row.slug, title: row.title }])}
      />
      <PageHeaderActions>
        {/* Порядок справа налево: колокольчик (в layout) → ⋯-меню →
            «Заблокировано». В DOM-слоте, значит, сначала lock-чип,
            потом меню. */}
        <KbLockHeaderChip
          pageId={row.id}
          initialLocked={isLocked}
          canEditBase={canEditBase}
          canLock={canLock}
        />
        {/* Справа налево: колокольчик, «?», ⋯, ⓘ, ☆, чип блокировки. */}
        <KbFavoriteToggle pageId={row.id} initialFavorited={favorited} />
        <EntityInfoPopover
          title="О странице"
          id={row.id}
          createdAt={row.created_at}
          createdByName={createdByName}
          createdByAvatarUrl={createdByAvatarUrl}
          updatedAt={row.updated_at}
          updatedByName={updatedByName}
          updatedByAvatarUrl={updatedByEntry?.avatarUrl ?? null}
          createdLabel="Создана"
          updatedLabel="Изменена"
          showTime
          extraRows={[
            {
              label: "Время чтения",
              value:
                row.plain_text && row.plain_text.trim().length > 0
                  ? `около ${estimateReadingMinutes(row.plain_text)} мин`
                  : null,
            },
          ]}
          footer={
            canViewAnalytics ? (
              <Link
                href={`/knowledge/overview/${row.slug}`}
                className="text-[13px] font-medium text-brand hover:underline"
              >
                Статистика страницы
              </Link>
            ) : undefined
          }
        />
        <KbPageMenu
          pageId={row.id}
          pageSlug={row.slug}
          pageTitle={row.title}
          childCount={descendantsCount}
          initialShowChildren={row.show_children !== false}
          initialRequiredReading={readStatus.required}
          initialLocked={isLocked}
          canEditBase={canEditBase}
          canDelete={canDelete}
          canDuplicate={canDuplicate}
          canExport={canExport}
          canImport={canImport}
          canManageTemplates={canManageTemplates}
          canManageRequiredReading={canManageRequiredReading}
          canLock={canLock}
          canViewVersionHistory={hasViewVersionHistory}
        />
      </PageHeaderActions>

      {/* Тело — общая рамка и колонка 720 (DS → «База знаний» →
          «Документ»). С компьютера у колонки свои поля по 40px: ручка
          блоков (плюс и перетаскивание) стоит левее текста и без них на
          узком окне налезала на дерево страниц. */}
      <PageFrame className="flex-1">
        <div className="mx-auto flex w-full max-w-[720px] flex-col gap-6 md:max-w-[800px] md:px-10">
          <KbPageEditor
            key={`${row.id}-${row.updated_at ?? row.created_at}`}
            pageId={row.id}
            afterTitle={
              <KbRequiredReadingBanner
                pageId={row.id}
                pageSlug={row.slug}
                pageTitle={row.title}
                stats={readingStats}
                canSeeReaders={hasManageRequiredReading}
                required={readStatus.required}
                initialReadAt={readStatus.myReadAt}
                timeZone={accountTimeZone}
                needsReread={readStatus.needsReread}
                accumulatedActiveSeconds={accumulatedActiveSeconds}
                readingMinutes={
                  row.plain_text && row.plain_text.trim().length > 0
                    ? estimateReadingMinutes(row.plain_text)
                    : null
                }
              />
            }
            afterContent={
              <KbChildrenList
                pageId={row.id}
                allPages={allPages}
                initialVisible={row.show_children !== false}
              />
            }
            initialTitle={row.title}
            initialIcon={row.icon}
            initialIconColor={row.icon_color}
            initialContent={contentBlocks}
            initialProperties={initialProperties}
            checkedMentionSlugs={checkedMentionSlugs}
            deletedMentionSlugs={deletedMentionSlugs}
            trashedMentionSlugs={trashedMentionSlugs}
            canEditBase={canEditBase}
            initialLocked={isLocked}
            canCreate={hasCreate}
            aiSlashEnabled={aiSlashEnabled}
            canComment={hasComment}
            accountId={activeAccountId}
            userId={currentUserId}
            currentUserName={currentUserProfile?.name ?? null}
            currentUserAvatarUrl={currentUserProfile?.avatarUrl ?? null}
            initialComments={initialComments}
            authorName={createdByName}
            authorAvatarUrl={createdByAvatarUrl}
            readingMinutes={
              row.plain_text && row.plain_text.trim().length > 0
                ? estimateReadingMinutes(row.plain_text)
                : null
            }
          />
          <KbBacklinks rows={backlinkRows} />
        </div>
      </PageFrame>
    </div>
  );
}

/**
 * Read-only просмотр soft-deleted страницы (Notion-style: страница в
 * корзине не 404-ит). Намеренно НЕ тянет view-data / tree / mentions /
 * required-reading / backlinks — это корзинная страница, аналитику
 * просмотра по ней не пишем (KbPageEditor без userId → не трекает),
 * меню действий заменено баннером «в корзине».
 */
async function DeletedKbPageView({ row }: { row: KbPageRow }) {
  const supabase = await createClient();

  // Каскадно-удалённый потомок — НЕ валидный root для restore/hard-
  // delete: `kb_hard_delete_cascade` отвергает не-root id, а
  // `kb_restore_cascade` восстановил бы только эту строку, оставив
  // её orphan'ом при удалённом родителе (Codex P1 на PR #334).
  // Единственная точка управления веткой — её root: редиректим туда.
  const isCascadeChild =
    !!row.deleted_root_id && row.deleted_root_id !== row.id;
  if (isCascadeChild) {
    const { data: rootRow } = await supabase
      .from("kb_pages")
      .select("slug")
      .eq("id", row.deleted_root_id as string)
      .maybeSingle();
    const rootSlug = (rootRow as { slug: string } | null)?.slug;
    if (rootSlug && rootSlug !== row.slug) {
      redirect(`/knowledge/${rootSlug}`);
    }
  }

  const [permissionCodes, descRes, deletedByRes] = await Promise.all([
    getCachedPermissions(),
    supabase
      .from("kb_pages")
      .select("id", { count: "exact", head: true })
      .eq("deleted_root_id", row.id)
      .neq("id", row.id),
    row.deleted_by
      ? supabase
          .from("profiles")
          .select("first_name, last_name")
          .eq("id", row.deleted_by)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  // root недоступен (hard-delete / RLS) и редирект не сработал —
  // показываем потомка read-only, но БЕЗ управляющих действий:
  // restore/hard-delete по не-root id некорректны.
  const canManage =
    !isCascadeChild && new Set(permissionCodes).has("kb.delete_pages");
  const descendantsCount = descRes.count ?? 0;
  const deletedByProfile = deletedByRes.data as {
    first_name: string | null;
    last_name: string | null;
  } | null;
  const deletedByName = deletedByProfile
    ? [deletedByProfile.first_name, deletedByProfile.last_name]
        .filter(Boolean)
        .join(" ") || null
    : null;

  const contentBlocks = (row.content as unknown as KbBlock[]) ?? [];
  const propsParsed = kbPropertiesSchema.safeParse(
    (row as unknown as { properties?: unknown }).properties ?? [],
  );
  const initialProperties: KbProperty[] = propsParsed.success
    ? propsParsed.data
    : [];

  return (
    <div className="flex-1 flex flex-col">
      <Breadcrumbs
        items={[
          { label: "База знаний", href: "/knowledge" },
          { label: "Корзина", href: "/knowledge/trash" },
          { label: row.title?.trim() || "Без названия" },
        ]}
      />

      <PageFrame className="flex-1">
        <div className="mx-auto flex w-full max-w-[720px] flex-col gap-6 md:max-w-[800px] md:px-10">
          {/* «В корзине» — плашкой в колонке документа */}
          <KbDeletedPageBanner
            pageId={row.id}
            pageSlug={row.slug}
            title={row.title}
            deletedAt={row.deleted_at}
            deletedByName={deletedByName}
            descendantsCount={descendantsCount}
            canManage={canManage}
          />
          <KbPageEditor
            key={`${row.id}-deleted`}
            pageId={row.id}
            initialTitle={row.title}
            initialIcon={row.icon}
            initialIconColor={row.icon_color}
            initialContent={contentBlocks}
            initialProperties={initialProperties}
            canEditBase={false}
            initialLocked={row.locked_at !== null}
          />
        </div>
      </PageFrame>
    </div>
  );
}

/**
 * Экран «недостаточно прав» для URL удалённой страницы под рядовым
 * сотрудником (нет `kb.delete_pages`). Раньше тут был notFound() →
 * пользователь видел 404, что выглядело как поломка. Контент удалённой
 * страницы НЕ загружается и НЕ рендерится (проверка существования —
 * только boolean через kb_deleted_page_slug_exists).
 */
function DeletedPageAccessDenied() {
  return (
    <div className="flex-1 flex flex-col">
      <Breadcrumbs
        items={[
          { label: "База знаний", href: "/knowledge" },
          { label: "Страница в корзине" },
        ]}
      />

      <PageFrame>
        <EmptyState
          icon={ShieldAlert}
          title="Страница в корзине"
          description="Чтобы открыть её, нужно право удалять страницы. Попросите доступ у руководителя"
        />
      </PageFrame>
    </div>
  );
}

/** Recursive descendants count via in-memory walk (cheap on KB scale). */
function countDescendants(allPages: KbPageTreeRow[], rootId: string): number {
  const childrenByParent = new Map<string, string[]>();
  for (const p of allPages) {
    if (!p.parent_id) continue;
    const arr = childrenByParent.get(p.parent_id) ?? [];
    arr.push(p.id);
    childrenByParent.set(p.parent_id, arr);
  }
  let count = 0;
  const stack = [rootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    const kids = childrenByParent.get(id) ?? [];
    count += kids.length;
    stack.push(...kids);
  }
  return count;
}
