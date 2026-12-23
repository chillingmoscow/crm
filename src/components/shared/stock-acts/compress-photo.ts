"use client";

import { fitWithin, PHOTO_MAX_SIDE } from "@/lib/stock/acts/form";

/** Браузер не открыл файл (HEIC на компьютере, повреждённый файл). */
export const PHOTO_DECODE_ERROR = "Не получилось открыть фото. Сфотографируйте ещё раз или выберите файл JPG или PNG";
const JPEG_QUALITY = 0.82;

async function decode(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      // Поворот по EXIF: снимок с телефона не ляжет набок.
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch {
      // Старый Safari не знает параметров — пробуем через <img>.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch {
    URL.revokeObjectURL(url);
    throw new Error(PHOTO_DECODE_ERROR);
  }
}

/**
 * Сжать фото на устройстве: JPEG, длинная сторона до 1600 px. Файл, который браузер не
 * может открыть, не отправляется — ошибка с понятным текстом.
 */
export async function compressActPhoto(file: File): Promise<File> {
  const image = await decode(file);
  try {
    const size = fitWithin(image.width, image.height, PHOTO_MAX_SIDE);
    if (size.width === 0) throw new Error(PHOTO_DECODE_ERROR);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(PHOTO_DECODE_ERROR);
    // Прозрачный PNG в JPEG — на белом, а не на чёрном.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.drawImage(image.source, 0, 0, size.width, size.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
    if (!blob) throw new Error(PHOTO_DECODE_ERROR);
    return new File([blob], "photo.jpg", { type: "image/jpeg" });
  } finally {
    image.close();
  }
}
