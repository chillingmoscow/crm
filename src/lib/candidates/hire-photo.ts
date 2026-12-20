import "server-only";
import type { LooseDb } from "../supabase/loose";
import { createAdminClient } from "../supabase/admin";

const IMAGES = ["image/jpeg", "image/png", "image/webp", "image/avif", "image/gif"];

/**
 * После найма первая фотография анкеты становится аватаром сотрудника.
 * Уже стоящее фото не трогаем. Сбой не должен ломать найм — вызывающий ловит ошибку.
 */
export async function copyCandidatePhotoToProfile(db: LooseDb, accountId: string, candidateId: string, userId: string): Promise<boolean> {
  const profile = await db.from<{ avatar_url: string | null }>("profiles").select("avatar_url").eq("id", userId).maybeSingle();
  if (profile.error) throw new Error(profile.error.message);
  if (profile.data?.avatar_url) return false;
  const files = await db
    .from<{ storage_path: string; mime_type: string }[]>("candidate_files")
    .select("storage_path,mime_type")
    .eq("account_id", accountId)
    .eq("candidate_id", candidateId)
    .eq("state", "ready")
    .not("storage_path", "is", null)
    .in("mime_type", IMAGES)
    .order("created_at")
    .order("id")
    .limit(1);
  if (files.error) throw new Error(files.error.message);
  const file = files.data?.[0];
  if (!file) return false;
  const admin = createAdminClient();
  const blob = await admin.storage.from("candidate-files").download(file.storage_path);
  if (blob.error || !blob.data) throw new Error(blob.error?.message ?? "Фото анкеты недоступно");
  const path = `${userId}/avatar`;
  const up = await admin.storage.from("avatars").upload(path, blob.data, { upsert: true, contentType: file.mime_type });
  if (up.error) throw new Error(up.error.message);
  const url = `${admin.storage.from("avatars").getPublicUrl(path).data.publicUrl}?t=${Date.now()}`;
  const saved = await db.from("profiles").update({ avatar_url: url }).eq("id", userId);
  if (saved.error) throw new Error(saved.error.message);
  return true;
}
