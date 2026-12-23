import type { StatusTone } from "@/components/ui/status-badge";
import type { AuditEvent } from "@/lib/audit/list";

export const CANDIDATE_STAGES = {
  new: "Новая анкета",
  review: "Можно рассмотреть",
  interview: "Собеседование",
  trial: "Стажировка",
  rejected: "Не подходит",
} as const;
export const STATUSES = {
  ...CANDIDATE_STAGES,
  hired: "Принят на работу",
} as const;
export type CandidateStatus = keyof typeof STATUSES;
export const CANDIDATE_SORT_FIELDS = [
  "full_name",
  "desired_position",
  "status",
  "stage_changed_at",
  "phone",
  "submitted_at",
  "age",
  "salary_expectation",
  "address",
  "experience",
  "education",
] as const;
export type CandidateSortField = (typeof CANDIDATE_SORT_FIELDS)[number];
export type CandidateSort = {
  field: CandidateSortField;
  direction: "asc" | "desc";
};
export type CandidatePage = {
  rows: Candidate[];
  total: number;
  page: number;
  pageSize: number;
};
/** Тон статуса: соседние этапы не делят цвет, «Принят» — success. «Не подходит» — серый:
 *  вопрос закрыт, красный оставлен для того, что требует действия. */
export const STATUS_TONES: Record<CandidateStatus, StatusTone> = {
  new: "neutral",
  review: "warning",
  interview: "info",
  trial: "accent",
  hired: "success",
  rejected: "neutral",
};
export type Candidate = {
  id: string;
  account_id: string;
  full_name: string;
  phone: string | null;
  phone_normalized: string;
  desired_position: string | null;
  age: number | null;
  address: string | null;
  social: Record<string, string>;
  education: string | null;
  experience: string | null;
  plans: string | null;
  family_status: string | null;
  drivers_license: string | null;
  salary_expectation: string | null;
  status: CandidateStatus;
  responsible_id: string | null;
  source: "manual" | "notion" | "tilda";
  source_id: string | null;
  source_url: string | null;
  submitted_at: string;
  /** Когда кандидат перешёл на нынешний этап; для новой анкеты — дата заявки. */
  stage_changed_at: string;
  created_at: string;
  updated_at: string;
  revision: number;
  hired_user_id: string | null;
  hired_venue_id: string | null;
  hired_role_id: string | null;
  hired_at: string | null;
  archived_at: string | null;
  photo_url?: string | null;
  /** Server-resized copies for the list avatar and its hover preview. */
  photo_thumb_url?: string | null;
  photo_preview_url?: string | null;
};
export type CandidatePhotos = Pick<
  Candidate, "photo_url" | "photo_thumb_url" | "photo_preview_url"
>;
export type CandidateFile = {
  id: string;
  name: string;
  state: "pending" | "ready" | "missing" | "error" | "external";
  /** Причина неудачного переноса из очереди (`jobs.ts`), не для показа как есть. */
  error?: string | null;
  storage_path: string | null;
  mime_type: string | null;
  original_url: string | null;
  url?: string | null;
};
export type Appointment = {
  id: string;
  venue_id: string | null;
  kind: "interview" | "trial";
  appointment_date: string;
  starts_at: string | null;
  timezone: string;
  location: string | null;
  interviewer_id: string | null;
  outcome: "scheduled" | "passed" | "no_show" | "rejected" | "canceled";
  notes: string | null;
  interview_feedback: {
    punctuality?: "early" | "on_time" | "late_warned" | "late";
    appearance?: string;
    communication?: string;
    smiled?: boolean | "occasionally";
  };
  created_at: string;
  revision: number;
};
export type Comment = {
  id: string;
  author_id: string | null;
  source_author: string | null;
  body: string;
  created_at: string;
  author_name?: string;
  author_avatar_url?: string | null;
  revision: number;
  updated_at: string;
};
export type CandidateEvent = {
  id: string;
  actor_id: string | null;
  kind: string;
  details: Record<string, unknown>;
  created_at: string;
  actor_name?: string;
};
export type HiringOptions = {
  positions: string[];
  active_venue_id: string | null;
  staff: { id: string; name: string; venue_id: string; role_id: string }[];
  venues: {
    id: string;
    name: string;
    timezone: string;
    can_hire: boolean;
    can_create_role: boolean;
  }[];
  roles: {
    id: string;
    name: string;
    venue_id: string;
    model_id: string | null;
    quickresto_role_id: number | null;
    rules: {
      valid_from: string;
      monthly_amount: number;
      rates: Record<
        string,
        Record<string, { base: number | null; percent: number | null }>
      >;
      config: Record<string, unknown>;
    }[];
  }[];
  members: { id: string; name: string }[];
};
export type AppointmentOptions = Pick<HiringOptions, "active_venue_id" | "venues" | "members">;
export type CandidatePermissions = {
  manage: boolean;
  hire: boolean;
  owner: boolean;
  integrations: boolean;
};
export type CandidateDetail = {
  viewer_id: string;
  candidate: Candidate;
  comments: Comment[];
  /** Первая страница общего журнала по анкете (`EntityAuditTab`). */
  audit: { events: AuditEvent[]; hasMore: boolean };
  /** Смены этапа и встречи за всю историю — для «Хода подбора». */
  stageEvents: CandidateEvent[];
  appointments: Appointment[];
  files: CandidateFile[];
  related: Pick<Candidate, "id" | "full_name" | "status" | "submitted_at">[];
  hire: {
    state: string;
    input: Record<string, unknown>;
    error?: string | null;
  } | null;
};
export type ListFilters = {
  search?: string;
  status?: string | string[];
  position?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
  sort?: CandidateSort[];
};
export type ConnectionView = {
  id: string;
  enabled: boolean;
  form_id: string;
  telegram_chat_id: string | null;
  telegram_configured: boolean;
  last_received_at: string | null;
  pending_jobs: number;
  failed_jobs: number;
} | null;
