/** Запрос с чужого сайта отклоняем: браузер сообщает источник в Sec-Fetch-Site. */
export function crossSite(request: { headers: Headers }): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return true;
  // Origin, если он есть, должен быть адресом самого приложения.
  const origin = request.headers.get("origin");
  if (origin !== null) {
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    try {
      if (!host || new URL(origin).host !== host) return true;
    } catch {
      return true;
    }
  }
  return false;
}
