// Определение формата фото по первым байтам (расширению и заявленному типу не верим).

export type ActPhotoKind = { mime: string; ext: string };

export const ACT_PHOTO_MAX_BYTES = 10 * 1024 * 1024;

const ascii = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.slice(from, to));

/** jpeg / png / webp / heic (heif) — иначе null. `head` — не меньше 16 первых байт. */
export function detectActPhoto(head: Uint8Array): ActPhotoKind | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)
    return { mime: "image/jpeg", ext: "jpg" };
  if (head.length >= 4 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47)
    return { mime: "image/png", ext: "png" };
  if (head.length >= 12 && ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP")
    return { mime: "image/webp", ext: "webp" };
  if (head.length >= 12 && ascii(head, 4, 8) === "ftyp") {
    const brand = ascii(head, 8, 12);
    if (["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"].includes(brand))
      return { mime: "image/heic", ext: "heic" };
  }
  return null;
}
