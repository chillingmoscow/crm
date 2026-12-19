import "server-only";

// Фото позиций актов: файл в приватный бакет `account-attachments`, строка в `account_files`
// (как вложения каталога), показ — постоянным адресом `mediaUrl`. Записывает сервис-ключ:
// у сотрудника, оформляющего акт, нет права `finance.upload_attachments`, а доступ уже
// проверил вызывающий (право на акты). Привязка к акту — внутри `stock_act_save`.

import { createAdminClient } from "@/lib/supabase/admin";
import { removeFreshUpload } from "@/lib/files/upload-cleanup";
import { mediaUrl } from "@/lib/storage/media";
import { ACT_PHOTO_MAX_BYTES, detectActPhoto } from "./image-type.ts";

export async function storeStockActPhoto(input: {
  accountId: string;
  userId: string;
  file: File;
}): Promise<{ fileId: string; url: string }> {
  const { file } = input;
  if (!file.size || file.size > ACT_PHOTO_MAX_BYTES) throw new Error("Выберите фотографию до 10 МБ");
  const kind = detectActPhoto(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
  if (!kind) throw new Error("Поддерживаются фотографии JPEG, PNG, WebP и HEIC");

  const now = new Date();
  const path = `${input.accountId}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${crypto.randomUUID()}-act.${kind.ext}`;
  const admin = createAdminClient();
  const uploaded = await admin.storage.from("account-attachments").upload(path, file, {
    contentType: kind.mime,
    upsert: false,
  });
  if (uploaded.error) throw new Error("Не удалось загрузить фотографию");

  const row = await admin
    .from("account_files")
    .insert({
      account_id: input.accountId,
      uploaded_by: input.userId,
      storage_path: path,
      name: `act-photo.${kind.ext}`,
      mime_type: kind.mime,
      size_bytes: file.size,
    })
    .select("id")
    .single();
  if (row.error || !row.data) {
    await removeFreshUpload({ fileId: null, storagePath: path });
    throw new Error("Не удалось сохранить фотографию");
  }
  return { fileId: row.data.id, url: mediaUrl("account-attachments", path, { access: "admin" }) };
}
