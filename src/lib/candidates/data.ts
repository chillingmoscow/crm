import "server-only";
import { cache } from "react";
import {
  createClient,
  getCachedUser,
  getCachedActiveAccountId,
  getCachedPermissionChecker,
} from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { asLooseDb } from "@/lib/supabase/loose";
import { listAuditEvents } from "@/lib/audit/list";
import type {
  Candidate,
  CandidateDetail,
  CandidateFile,
  CandidatePermissions,
  Comment,
  Appointment,
  CandidateEvent,
  HiringOptions,
  ListFilters,
  CandidatePage,
  CandidatePhotos,
  CandidateStatus,
} from "./types";
import { listStatuses } from "./list-statuses";
import { uuid, normalizePhone } from "./schema";
import { mediaUrl, type MediaTransform } from "@/lib/storage/media";
export const candidateScope = cache(async () => {
  const [user, accountId, can, client] = await Promise.all([
    getCachedUser(),
    getCachedActiveAccountId(),
    getCachedPermissionChecker(),
    createClient(),
  ]);
  if (!user || !accountId) throw new Error("Войдите в аккаунт");
  if (!can("people.manage_candidates"))
    throw new Error("Нет доступа к кандидатам");
  const owner = await client
    .from("accounts")
    .select("owner_id")
    .eq("id", accountId)
    .maybeSingle();
  const permissions: CandidatePermissions = {
    manage: can("people.manage_candidates"),
    hire: can("people.manage_candidates"),
    owner: owner.data?.owner_id === user.id,
    integrations: can("settings.manage_integrations"),
  };
  return {
    user,
    accountId,
    client,
    db: asLooseDb(client),
    admin: asLooseDb(createAdminClient()),
    permissions,
  };
});
function check<T>(r: { data: T | null; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
}
export async function candidateOptions(): Promise<HiringOptions> {
  const s = await candidateScope();
  return check(await s.db.rpc("candidate_hiring_options", {})) as HiringOptions;
}
type CandidateScope = Awaited<ReturnType<typeof candidateScope>>;
function appointmentQuery(s: CandidateScope, id: string) {
  return s.db.from<Appointment[]>("candidate_appointments").select("*")
    .eq("candidate_id", id).eq("account_id", s.accountId)
    .order("appointment_date", { ascending: false })
    .order("starts_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false }).order("id", { ascending: false });
}
export async function candidateAppointments(id: string) {
  const scope = await candidateScope();
  return check(await appointmentQuery(scope, uuid.parse(id))) ?? [];
}
function candidateQuery(s: CandidateScope, filters: ListFilters) {
  let query = s.db
    .from<Candidate[]>("candidates")
    .select("*", { count: "exact" })
    .eq("account_id", s.accountId)
    .neq("status", "hired");
  for (const sort of filters.sort ?? []) {
    // «На этапе» сортируется по сроку: по возрастанию — кто перешёл позже,
    // то есть дата перехода идёт в обратном порядке.
    const byStageAge = sort.field === "stage_changed_at";
    // У отказанных срока нет («—»): при сортировке по сроку — в конец списка.
    if (byStageAge) query = query.order("stage_waiting", { ascending: false });
    query = query.order(sort.field === "status" ? "status_order" : sort.field, {
      ascending: byStageAge ? sort.direction !== "asc" : sort.direction === "asc",
      nullsFirst: false,
    });
  }
  if (!filters.sort?.some((s) => s.field === "submitted_at"))
    query = query.order("submitted_at", { ascending: false });
  query = query.order("id", { ascending: false });
  // Архива анкет нет, но в данных могут остаться записи с archived_at: они скрыты.
  query = query.is("archived_at", null);
  const search = (filters.search ?? "")
    .replace(/[,()%_*\\]/g, " ")
    .trim()
    .slice(0, 100);
  if (search)
    query = query.or(
      `full_name.ilike.%${search}%,phone.ilike.%${search}%,desired_position.ilike.%${search}%${normalizePhone(search).length >= 3 ? ",phone_normalized.ilike.%" + normalizePhone(search) + "%" : ""}`,
    );
  if (Array.isArray(filters.status)) {
    if (filters.status.length) query = query.in("status", filters.status);
  } else if (filters.status) query = query.eq("status", filters.status);
  if (filters.position) query = query.eq("desired_position", filters.position);
  // Business dates are interpreted in the account's recruiting timezone (Moscow for the initial Tilda form).
  if (filters.from || filters.to) {
    const from = filters.from ? `${filters.from}T00:00:00+03:00` : null;
    const to = filters.to ? `${filters.to}T23:59:59.999+03:00` : null;
    query = query.or(
      [
        from ? `submitted_at.gte.${from}` : null,
        to ? `submitted_at.lte.${to}` : null,
      ].filter(Boolean).length === 2
        ? `and(submitted_at.gte.${from},submitted_at.lte.${to})`
        : from
          ? `submitted_at.gte.${from}`
          : `submitted_at.lte.${to}`,
    );
  }
  return query;
}
async function candidatePage(
  s: CandidateScope,
  filters: ListFilters,
): Promise<CandidatePage> {
  let page = Math.max(0, Math.min(filters.page ?? 0, 10000));
  const pageSize = Math.max(1, Math.min(filters.pageSize ?? 25, 100));
  const query = candidateQuery(s, filters);
  let result = await query.range(page * pageSize, (page + 1) * pageSize - 1);
  let rows = check(result) ?? [];
  const total = result.count ?? rows.length;
  const lastPage = Math.max(0, Math.ceil(total / pageSize) - 1);
  if (page > lastPage) {
    page = lastPage;
    result = await query.range(page * pageSize, (page + 1) * pageSize - 1);
    rows = check(result) ?? [];
  }
  return { rows, total, page, pageSize };
}
/** Колонки доски: сколько анкет этапа показываем и в каком порядке. */
const BOARD_LIMIT = { active: 50, rejected: 25 } as const;
export type CandidateBoardData = {
  columns: Partial<Record<CandidateStatus, { rows: Candidate[]; total: number }>>;
  /** Анкеты с начатым и не законченным оформлением — их можно принять с любого этапа. */
  reserved: string[];
};
/**
 * Доска кандидатов: по запросу на этап, у каждого свой предел и общий счёт,
 * чтобы колонка честно писала «Показаны N из M». В работе — дольше всех
 * ждущие сверху, у отказов — последние.
 */
export async function candidateBoard(
  filters: Omit<ListFilters, "status" | "sort" | "page" | "pageSize">,
  stages: Exclude<CandidateStatus, "hired">[],
): Promise<CandidateBoardData> {
  const s = await candidateScope();
  const [pages, hires] = await Promise.all([
    Promise.all(
      stages.map((status) =>
        candidatePage(s, {
          ...filters,
          status: [status],
          sort: [
            {
              field: "stage_changed_at",
              direction: status === "rejected" ? "asc" : "desc",
            },
          ],
          page: 0,
          pageSize: status === "rejected" ? BOARD_LIMIT.rejected : BOARD_LIMIT.active,
        }),
      ),
    ),
    s.admin
      .from<{ candidate_id: string }[]>("candidate_hires")
      .select("candidate_id")
      .eq("account_id", s.accountId)
      .eq("state", "reserved")
      .limit(1000),
  ]);
  return {
    columns: Object.fromEntries(
      stages.map((status, i) => [status, { rows: pages[i].rows, total: pages[i].total }]),
    ),
    reserved: (check(hires) ?? []).map((h) => h.candidate_id),
  };
}
export async function candidatePhotos(ids: string[]): Promise<Record<string, CandidatePhotos>> {
  const s = await candidateScope();
  const files = check(await s.db
    .from<{ candidate_id: string; storage_path: string }[]>("candidate_files")
    .select("candidate_id,storage_path,candidates!inner()")
    .eq("account_id", s.accountId)
    .eq("state", "ready")
    .neq("candidates.status", "hired")
    .not("storage_path", "is", null)
    .in("mime_type", ["image/jpeg", "image/png", "image/webp", "image/avif", "image/gif"])
    .in("candidate_id", ids)
    .order("created_at")
    .order("id")) ?? [];
  const avatarPaths = new Map<string, string>();
  for (const file of files) {
    if (!avatarPaths.has(file.candidate_id))
      avatarPaths.set(file.candidate_id, file.storage_path);
  }
  if (!avatarPaths.size) return {};

  // Постоянные адреса (`mediaUrl`): браузер держит фото месяц. Файл читается
  // от имени пользователя — с теми же правилами хранилища, что и прежняя
  // подписанная ссылка; доступ к кандидатам проверен выше.
  const photo = (path: string, transform?: MediaTransform) =>
    mediaUrl("candidate-files", path, { transform });
  return Object.fromEntries(
    [...avatarPaths].map(([id, path]) => [
      id,
      {
        photo_thumb_url: photo(path, { width: 96, height: 96, resize: "cover" }),
        photo_preview_url: photo(path, { width: 640, resize: "contain" }),
        photo_url: photo(path),
      },
    ]),
  );
}
export async function candidateList(
  filters: ListFilters = {},
): Promise<CandidatePage> {
  const s = await candidateScope();
  // Доска задаёт этап сама и сюда не ходит — отказы у неё своей колонкой.
  return candidatePage(s, {
    ...filters,
    status: listStatuses(filters.status, filters.search) ?? [],
  });
}
export async function candidateDetail(id: string): Promise<CandidateDetail | null> {
  const s = await candidateScope();
  uuid.parse(id);
  const candidate = check(
    await s.db
      .from<Candidate>("candidates")
      .select("*")
      .eq("id", id)
      .eq("account_id", s.accountId)
      .is("archived_at", null)
      .maybeSingle(),
  );
  if (!candidate) return null;
  const [comments, audit, appointments, files, related, hire, stageEvents] =
    await Promise.all([
      s.db
        .from<Comment[]>("candidate_comments")
        .select("*")
        .eq("candidate_id", id)
        .eq("account_id", s.accountId)
        .is("deleted_at", null)
        .order("created_at"),
      // Журнал — общий (audit_logs), как у сотрудника и должности; события
      // анкеты читаются с доступом к кандидатам (миграция 354).
      listAuditEvents({ entityType: "candidate", entityId: id }),
      appointmentQuery(s, id),
      s.db
        .from<CandidateFile[]>("candidate_files")
        .select("*")
        .eq("candidate_id", id)
        .eq("account_id", s.accountId)
        .order("created_at"),
      candidate.phone_normalized
        ? s.db
            .from<CandidateDetail["related"]>("candidates")
            .select("id,full_name,status,submitted_at")
            .eq("account_id", s.accountId)
            .eq("phone_normalized", candidate.phone_normalized)
            .neq("id", id)
            .is("archived_at", null)
            .limit(20)
        : Promise.resolve({ data: [], error: null }),
      s.admin
        .from<CandidateDetail["hire"]>("candidate_hires")
        .select("state,input,error")
        .eq("account_id", s.accountId)
        .eq("candidate_id", id)
        .maybeSingle(),
      // «Ход подбора» — смены этапа и встречи за всю историю: журнал
      // постраничный, и у кандидата с длинной перепиской ранние шаги
      // выпали бы из хода.
      s.db
        .from<CandidateEvent[]>("candidate_events")
        .select("*")
        .eq("candidate_id", id)
        .eq("account_id", s.accountId)
        .or(
          "kind.in.(appointment_created,appointment_updated),details->changes->status.not.is.null",
        )
        .order("created_at", { ascending: true })
        // Потолок на всякий случай: смен этапа и встреч у кандидата единицы;
        // сортировка от ранних сохраняет начало хода.
        .limit(1000),
    ]);
  const cs = check(comments) ?? [],
    ss = check(stageEvents) ?? [],
    fs = check(files) ?? [];
  const authorIds = [
    ...new Set(
      [...cs.map((c) => c.author_id), ...ss.map((e) => e.actor_id)].filter(
        (id): id is string => Boolean(id),
      ),
    ),
  ];
  const names = new Map<string, string>();
  const avatars = new Map<string, string | null>();
  if (authorIds.length) {
    const profiles =
      check(
        await s.admin
          .from<
            {
              id: string;
              first_name: string | null;
              last_name: string | null;
              avatar_url: string | null;
            }[]
          >("profiles")
          .select("id,first_name,last_name,avatar_url")
          .in("id", authorIds),
      ) ?? [];
    for (const p of profiles) {
      names.set(p.id, [p.first_name, p.last_name].filter(Boolean).join(" "));
      avatars.set(p.id, p.avatar_url);
    }
  }
  await Promise.all(
    fs.map(async (f) => {
      if (!f.storage_path) return;
      // Картинки — постоянным адресом с кэшем на месяц; документы (PDF) —
      // по-прежнему подписанной ссылкой: их открывают, а не показывают.
      if (f.mime_type?.startsWith("image/")) {
        f.url = mediaUrl("candidate-files", f.storage_path);
        return;
      }
      const r = await s.client.storage
        .from("candidate-files")
        .createSignedUrl(f.storage_path, 1800);
      f.url = r.data?.signedUrl ?? null;
    }),
  );
  return {
    viewer_id: s.user.id,
    candidate,
    comments: cs.map((c) => ({
      ...c,
      author_avatar_url: avatars.get(c.author_id ?? "") ?? null,
      author_name:
        names.get(c.author_id ?? "") ?? c.source_author ?? "Импорт из Notion",
    })),
    audit: { events: audit.events, hasMore: audit.hasMore },
    stageEvents: ss.map((e) => ({
      ...e,
      actor_name: names.get(e.actor_id ?? "") ?? "Система",
    })),
    appointments: check(appointments) ?? [],
    files: fs,
    related: check(related) ?? [],
    hire: check(hire),
  };
}
