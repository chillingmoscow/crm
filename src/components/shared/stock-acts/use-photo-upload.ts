"use client";

import { useCallback, useState } from "react";

import { uploadStockActPhoto as uploadStockActPhotoRaw } from "@/app/(dashboard)/documents/writeoffs/acts-actions";
import { actionErrorMessage, unwrapAction } from "@/lib/actions/result";
import { deploySafe } from "@/lib/deploy/client";
import { runWithConcurrency } from "@/lib/run-with-concurrency";
import type { ActFormPhoto } from "@/lib/stock/acts/form";
import { compressActPhoto } from "./compress-photo";

const uploadStockActPhoto = deploySafe(uploadStockActPhotoRaw);

/**
 * Загрузка фото в открытую форму. `requestKey` — ключ этой формы: её могли очистить или открыть
 * другую, пока фото грузилось, и чужим оно не станет — это проверяет `onUploaded`.
 */
export function usePhotoUpload(onUploaded: (requestKey: string, photo: ActFormPhoto) => void) {
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const clearError = useCallback(() => setError(null), []);

  async function upload(requestKey: string, files: File[]) {
    setError(null);
    setUploading((n) => n + files.length);
    // Пачкой по три: по одному — долго, все сразу — тяжело для телефона.
    await runWithConcurrency(files, 3, async (file) => {
      try {
        const data = new FormData();
        data.append("file", await compressActPhoto(file));
        const photo = unwrapAction(await uploadStockActPhoto(data));
        onUploaded(requestKey, { fileId: photo.fileId, url: photo.url });
      } catch (e) {
        setError(actionErrorMessage(e, "Не удалось загрузить фотографию"));
      } finally {
        setUploading((n) => Math.max(0, n - 1));
      }
    });
  }
  return { uploading, error, clearError, upload };
}
