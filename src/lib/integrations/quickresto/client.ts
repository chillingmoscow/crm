import { createQuickRestoRequestQueue } from "./request-queue.ts";
import { scanPages } from "./paging.ts";
import { findMarker } from "../../stock/acts/qr-body.ts";

export { QuickRestoRateLimitError } from "./request-queue.ts";

export type QuickRestoTableScheme = {
  id: number;
  name?: string;
  itemTitle?: string;
  address?: { fullAddress?: string } | null;
  webHalls?: unknown[];
  tables?: unknown[];
  [key: string]: unknown;
};

export type QuickRestoRole = {
  id: number;
  title?: string;
  systemRole?: string;
  comment?: string;
  backOfficeUser?: boolean;
  frontOfficeUser?: boolean;
  courierUser?: boolean;
  rightLinks?: unknown[];
  [key: string]: unknown;
};

export type QuickRestoEmployeeListItem = {
  id: number;
  systemEmployee?: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  fullName?: string;
  blocked?: boolean;
  dateOfBirth?: string;
  user?: { id?: number };
  allowedTablesSchemes?: Array<{ id?: number }>;
  [key: string]: unknown;
};

export type QuickRestoEmployeeRead = QuickRestoEmployeeListItem & {
  user?: {
    id?: number;
    login?: string;
    telegramId?: string;
    role?: {
      id?: number;
      title?: string;
      systemRole?: string;
    };
    [key: string]: unknown;
  };
};

export type QuickRestoMeasureUnit = {
  id?: number;
  version?: number;
  name?: string;
  fullName?: string;
  code?: string;
  systemUnit?: string;
  parentRatio?: number;
  [key: string]: unknown;
};

export type QuickRestoStoreItemTag = {
  id?: number;
  version?: number;
  name?: string;
  iconImage?: string;
  [key: string]: unknown;
};

export type QuickRestoSingleCategory = {
  id: number;
  name?: string;
  itemTitle?: string;
  parentId?: number;
  parentItem?: { id?: number; name?: string; itemTitle?: string; [key: string]: unknown } | null;
  serverRegisterTime?: string;
  [key: string]: unknown;
};

export type QuickRestoSingleProduct = {
  id: number;
  version?: number;
  name?: string;
  itemTitle?: string;
  article?: string;
  barCode?: string;
  code1C?: string;
  measureUnit?: QuickRestoMeasureUnit | null;
  ratio?: number;
  parentId?: number;
  parentItem?: { id?: number; name?: string; itemTitle?: string; [key: string]: unknown } | null;
  storeItemTags?: QuickRestoStoreItemTag[];
  currentPrimeCost?: number;
  storeQuantityKg?: number;
  limit?: number;
  serverRegisterTime?: string;
  [key: string]: unknown;
};

export type QuickRestoStoreItem = QuickRestoSingleCategory | QuickRestoSingleProduct;

export type QuickRestoStore = {
  id: number;
  title?: string;
  storeCode?: string;
  description?: string;
  liteBusiness?: { id?: number; title?: string; name?: string; [key: string]: unknown } | null;
  [key: string]: unknown;
};

export type QuickRestoInventoryProductRef = {
  id?: number;
  name?: string;
  itemTitle?: string;
  article?: string;
  barCode?: string;
  measureUnit?: QuickRestoMeasureUnit | null;
  [key: string]: unknown;
};

export type QuickRestoInventoryItem2 = {
  id?: number;
  product?: QuickRestoInventoryProductRef | null;
  measureUnit?: QuickRestoMeasureUnit | null;
  actualAmount?: number | null;
  vat?: unknown;
  [key: string]: unknown;
};

export type QuickRestoInventoryDocument2 = {
  id: number;
  documentNumber?: string;
  invoiceDate?: string | number;
  store?: QuickRestoStore | null;
  processed?: boolean;
  lastUpdateDate?: string | number;
  shortfallSum?: number;
  surplusSum?: number;
  comment?: string;
  prefabricatedItems?: QuickRestoInventoryItem2[];
  disassembledItems?: QuickRestoInventoryItem2[];
  effectedItems?: QuickRestoInventoryItem2[];
  [key: string]: unknown;
};

type QuickRestoBackOfficeSelectResponse<T> =
  | T[]
  | {
      data?: T[];
      ds?: Array<T | { object?: T; [key: string]: unknown }>;
      rows?: T[];
      items?: T[];
      list?: T[];
      result?: T[];
      total?: number;
      count?: number;
      totalCount?: number;
      [key: string]: unknown;
    };

const TABLE_SCHEME_CLASS =
  "ru.edgex.quickresto.modules.front.tablemanagement.TableScheme";
const TABLE_SCHEME_MODULE = "front.tablemanagement";

const ROLE_CLASS = "ru.edgex.platform.service.user.Role";
const ROLE_MODULE = "users.role";

const EMPLOYEE_CLASS =
  "ru.edgex.quickresto.modules.personnel.employee.Employee";
const EMPLOYEE_MODULE = "personnel.employee";

const SINGLE_PRODUCT_CLASS =
  "ru.edgex.quickresto.modules.warehouse.nomenclature.singleproduct.SingleProduct";
const SINGLE_CATEGORY_CLASS =
  "ru.edgex.quickresto.modules.warehouse.nomenclature.singleproduct.SingleCategory";
const SINGLE_PRODUCT_MODULE = "warehouse.nomenclature.singleproduct";

// Блюда и полуфабрикаты — отдельные модули номенклатуры (по аналогии с
// singleproduct). Класс-суффикс из raw_payload позиций акта: Dish / SemiProduct.
const DISH_CLASS = "ru.edgex.quickresto.modules.warehouse.nomenclature.dish.Dish";
const DISH_MODULE = "warehouse.nomenclature.dish";
const SEMIPRODUCT_CLASS =
  "ru.edgex.quickresto.modules.warehouse.nomenclature.semiproduct.SemiProduct";
const SEMIPRODUCT_MODULE = "warehouse.nomenclature.semiproduct";

// Модификаторы блюд: отдельный модуль номенклатуры, иерархия как у блюд —
// группа модификаторов (ModifierGroup) и модификатор (Modifier) внутри неё.
const MODIFIER_CLASS = "ru.edgex.quickresto.modules.warehouse.nomenclature.mods.Modifier";
const MODIFIER_GROUP_CLASS =
  "ru.edgex.quickresto.modules.warehouse.nomenclature.mods.ModifierGroup";
const MODIFIER_MODULE = "warehouse.nomenclature.mods";

// Классы категорий. Подтверждены пробой на живом подключении: плоский list по
// модулю блюд вернул 12 объектов класса DishCategory, по модулю полуфабрикатов
// — 4 объекта SemiCategory. То есть иерархия здесь ровно как у ингредиентов:
// корень — категории, товары лежат ниже.
const DISH_CATEGORY_CLASS =
  "ru.edgex.quickresto.modules.warehouse.nomenclature.dish.DishCategory";
const SEMIPRODUCT_CATEGORY_CLASS =
  "ru.edgex.quickresto.modules.warehouse.nomenclature.semiproduct.SemiCategory";

const STORE_CLASS = "ru.edgex.quickresto.modules.warehouse.store.Store";
const STORE_MODULE = "warehouse.store";

const INVENTORY_DOCUMENT_READ_CLASS =
  "ru.edgex.quickresto.modules.warehouse.inventory.document.InventoryDocument";
const INVENTORY_DOCUMENT_READ_MODULE = "warehouse.inventory.document";
const INVENTORY_DOCUMENT_UPDATE_CLASS =
  "ru.edgex.quickresto.modules.warehouse.inventory.document.InventoryDocument2";
const INVENTORY_DOCUMENT_UPDATE_MODULE = "warehouse.inventory.document.v2";

const QUICK_RESTO_REQUEST_TIMEOUT_MS = 20_000;
/** Тело ответа после заголовков — не дольше: большие отчёты читаются десятки секунд. */
const QUICK_RESTO_BODY_TIMEOUT_MS = 60_000;

/** Срок на тело: без него зависший ответ держит очередь Quick Resto минутами. */
function limitBody(response: Response, controller: AbortController): Response {
  const timer = setTimeout(() => controller.abort(), QUICK_RESTO_BODY_TIMEOUT_MS);
  timer.unref?.();
  return response;
}

function withAuthHeader(login: string, password: string): HeadersInit {
  const encoded = Buffer.from(`${login}:${password}`).toString("base64");
  return {
    Authorization: `Basic ${encoded}`,
    Connection: "keep-alive",
    "Content-Type": "application/json",
  };
}

function buildBaseUrl(layerName: string) {
  return `https://${layerName}.quickresto.ru/platform/online/api`;
}

export function buildQuickRestoBackOfficeOrigin(input: {
  layerName: string;
  baseUrl?: string | null;
}) {
  const raw = input.layerName
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .replace(/\.quickresto\.ru$/i, "")
    .trim();
  return `https://${raw}.quickresto.ru`;
}

function splitCombinedSetCookieHeader(value: string) {
  return value.split(/,(?=\s*[A-Za-z0-9_-]+=)/g).map((part) => part.trim()).filter(Boolean);
}

function getSetCookieHeaders(headers: Headers) {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof withGetSetCookie.getSetCookie === "function") {
    return withGetSetCookie.getSetCookie();
  }

  const raw = headers.get("set-cookie");
  return raw ? splitCombinedSetCookieHeader(raw) : [];
}

export function buildQuickRestoBackOfficeCookieHeader(setCookieHeaders: string[]) {
  const pairs = setCookieHeaders
    .map((value) => String(value).split(";")[0]?.trim())
    .filter((value): value is string => Boolean(value && value.includes("=")));

  // Merge по имени: более поздний Set-Cookie перезаписывает прежний
  // (семантика map, как в n8n-флоу входа в Keycloak).
  const byName = new Map<string, string>();
  for (const pair of pairs) {
    const name = pair.split("=")[0]?.trim();
    if (!name) continue;
    byName.set(name, pair);
  }

  return Array.from(byName.values()).join("; ");
}

const KEYCLOAK_AUTH_BASE = "https://id.quickresto.ru/realms/QR/protocol/openid-connect";
const KEYCLOAK_CLIENT_ID = "qrbo-frontend";

// Маршрут прода (Timeweb, СПб) → id.quickresto.ru периодически деградирует
// (40–60% потерь, таймауты TCP-коннекта; диагноз — mtr/curl с прода). Это
// pre-delivery сетевые сбои, их имеет смысл ретраить; HTTP-ответы (в т.ч.
// 5xx), TLS-ошибки и наш собственный 20с-таймаут — нет.
const QUICK_RESTO_RETRYABLE_NETWORK_CODES: ReadonlySet<string> = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "ECONNABORTED",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

// Задержки между 1-й и 2-й, 2-й и 3-й попыткой (итого 3 попытки, ≤ ~34с при
// undici connect-timeout 10с на попытку — укладывается в server-action лимит).
const QUICK_RESTO_FETCH_RETRY_DELAYS_MS = [1_000, 3_000] as const;

function isRetryableQuickRestoNetworkError(error: unknown): boolean {
  const code = (error as { cause?: { code?: string } })?.cause?.code;
  return code !== undefined && QUICK_RESTO_RETRYABLE_NETWORK_CODES.has(code);
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

// Node кидает сырой TypeError("fetch failed") с cause (ENOTFOUND, ECONNREFUSED,
// ECONNRESET, CERT_* …). Без раскрытия причины в UI непонятно, что сломалось —
// DNS, TLS или файрвол. Прячем за сообщением с хостом и кодом.
function throwQuickRestoNetworkError(url: string, error: unknown): never {
  const cause = (error as { cause?: { code?: string; message?: string } })?.cause;
  const code = cause?.code;
  const detail =
    cause?.message || (error instanceof Error ? error.message : String(error));
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    // не-URL — оставляем как есть
  }
  throw new Error(
    `Quick Resto: не удалось соединиться с ${host}${code ? ` (${code})` : ""}: ${detail}`,
  );
}

const queueQuickRestoRequest = createQuickRestoRequestQueue();

function fetchQuickRestoData(url: string, init: RequestInit) {
  const method = init.method ?? "GET";
  const pathname = new URL(url).pathname;
  const inventoryUpdate = method === "POST" &&
    pathname === "/platform/data/warehouse.inventory.items/update";
  // Позиции акта создаются по одной: без паузы запросы идут раз в ~30 мс, и
  // nginx Quick Resto после пары десятков отвечает 429. С паузой 300 мс 265
  // позиций прошли без единого отказа (прод, 27.11.2026).
  const inventoryItemCreate = method === "POST" && (
    pathname === "/platform/data/warehouse.inventory.items/create" ||
    // Строки акта списания — та же очередь и та же пауза.
    pathname === "/platform/data/warehouse.documents.items.discard/create" ||
    pathname === "/platform/data/warehouse.documents.items.cooking/create" ||
    pathname === "/platform/data/warehouse.documents.items.processing.components/create" ||
    pathname === "/platform/data/warehouse.documents.items.incoming/create"
  );
  return queueQuickRestoRequest(url, async () => {
    // The timeout belongs to the HTTP attempt, not time spent in the queue.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), QUICK_RESTO_REQUEST_TIMEOUT_MS);
    try {
      return limitBody(await fetch(url, { ...init, signal: controller.signal }), controller);
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`Quick Resto request timed out after ${QUICK_RESTO_REQUEST_TIMEOUT_MS / 1000}s`);
      }
      throwQuickRestoNetworkError(url, error);
    } finally {
      clearTimeout(timeout);
    }
  }, {
    // Absolute item quantities can be retried after a rejected request. Do not
    // replay creates, processing actions, ambiguous timeouts or network errors.
    retryRateLimit: method === "GET" || inventoryUpdate,
    intervalMs: inventoryUpdate ? 250 : inventoryItemCreate ? 300 : 0,
  });
}

// KC login and public API reads may retry network failures. Creates must pass
// retryNetwork: false and reconcile their result before another write. Data API
// requests use callQuickRestoBackOfficeData with method-specific retry rules.
// timeoutMs — ожидание ответа (заголовков) на одну попытку; по умолчанию 20 с.
export async function quickRestoFetch(
  url: string,
  init: RequestInit,
  options: { retryNetwork?: boolean; timeoutMs?: number } = {},
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? QUICK_RESTO_REQUEST_TIMEOUT_MS;
  for (let attempt = 0; ; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return limitBody(await fetch(url, {
        ...init,
        cache: "no-store",
        redirect: "manual",
        signal: controller.signal,
      }), controller);
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(
          `Quick Resto back-office request timed out after ${timeoutMs / 1000}s`,
        );
      }
      const delay = QUICK_RESTO_FETCH_RETRY_DELAYS_MS[attempt];
      if (options.retryNetwork !== false && delay !== undefined && isRetryableQuickRestoNetworkError(error)) {
        await sleep(delay);
        continue;
      }
      throwQuickRestoNetworkError(url, error);
    } finally {
      clearTimeout(timeout);
    }
  }
}

// Keycloak отдаёт loginAction-URL в JSON-теле HTML-страницы, где слэши
// экранированы (\"…\/…\") — вытаскиваем и декодируем, как в n8n-флоу.
function extractKeycloakLoginAction(body: string): string | null {
  const match = body.match(/"loginAction":\s*"([^"]+)"/);
  if (!match) return null;
  return match[1].replace(/\\\//g, "/");
}

// Аккумуляция cookies между шагами KC-флоу: более поздний Set-Cookie
// перезаписывает cookie с тем же именем (map-семантика как в n8n).
function mergeKeycloakCookieHeader(prev: string, setCookieHeaders: string[]) {
  const prevPairs = prev
    ? prev.split("; ").filter(Boolean).map((pair) => `${pair};`)
    : [];
  return buildQuickRestoBackOfficeCookieHeader([...prevPairs, ...setCookieHeaders]);
}

function keycloakQueryParam(url: string, key: string): string | null {
  const query = url.split("?")[1] ?? "";
  for (const pair of query.split("&")) {
    const eq = pair.indexOf("=");
    const name = decodeURIComponent(eq > -1 ? pair.slice(0, eq) : pair);
    if (name === key) {
      return eq > -1 ? decodeURIComponent(pair.slice(eq + 1).replace(/\+/g, " ")) : "";
    }
  }
  return null;
}

/**
 * Вход в Quick Resto back-office через Keycloak (после перехода QR со
 * Spring-security на OIDC; см. n8n-флоу «QR / Login Keycloak»):
 *
 *   1. GET  /realms/QR/.../auth?client_id=qrbo-frontend&redirect_uri=…  → cookies + loginAction
 *   2. POST loginAction  (identifier, identifierType=loginOrEmail)      → cookies + loginAction
 *   3. POST loginAction  (password)                                     → Location с ?code=
 *   4. POST /realms/QR/.../token (authorization_code)                   → access_token
 *
 * Возвращает Authorization-заголовок («Bearer …») и срок жизни токена.
 */
export async function loginQuickRestoBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  login: string;
  password: string;
}) {
  const redirectUri = `${buildQuickRestoBackOfficeOrigin(input)}/`;

  // Шаг 1: страница логина (ставит KC-cookies, отдаёт loginAction).
  const authUrl =
    `${KEYCLOAK_AUTH_BASE}/auth?${new URLSearchParams({
      client_id: KEYCLOAK_CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid",
      response_mode: "query",
    }).toString()}`;
  const authPage = await quickRestoFetch(authUrl, { method: "GET" });
  if (authPage.status >= 400) {
    throw new Error(`Quick Resto (Keycloak): страница входа недоступна (${authPage.status})`);
  }
  let cookieHeader = buildQuickRestoBackOfficeCookieHeader(
    getSetCookieHeaders(authPage.headers),
  );
  let loginAction = extractKeycloakLoginAction(await authPage.text());
  if (!loginAction) {
    throw new Error("Quick Resto (Keycloak): loginAction не найден на странице входа");
  }

  // Шаг 2: идентификатор (логин/email).
  const identifierResponse = await quickRestoFetch(loginAction, {
    method: "POST",
    headers: {
      Cookie: cookieHeader,
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    },
    body: new URLSearchParams({
      identifier: input.login,
      identifierType: "loginOrEmail",
    }).toString(),
  });
  cookieHeader = mergeKeycloakCookieHeader(
    cookieHeader,
    getSetCookieHeaders(identifierResponse.headers),
  );
  loginAction = extractKeycloakLoginAction(await identifierResponse.text());
  if (!loginAction) {
    throw new Error(
      `Quick Resto (Keycloak): не получен loginAction после ввода логина (статус ${identifierResponse.status})`,
    );
  }

  // Шаг 3: пароль. Успех = redirect с ?code= в Location.
  const passwordResponse = await quickRestoFetch(loginAction, {
    method: "POST",
    headers: {
      Cookie: cookieHeader,
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    },
    body: new URLSearchParams({ password: input.password }).toString(),
  });
  const location = passwordResponse.headers.get("location");
  const code = location ? keycloakQueryParam(location, "code") : null;
  if (!code) {
    // KC при неверном пароле re-render-ит форму логина вместо redirect'а.
    if (passwordResponse.status < 400 && !location) {
      throw new Error("Неверный логин или пароль back-office пользователя Quick Resto");
    }
    throw new Error(
      `Quick Resto (Keycloak): не получен code после ввода пароля (статус ${passwordResponse.status})`,
    );
  }

  // Шаг 4: обмен code на access_token.
  const tokenResponse = await quickRestoFetch(`${KEYCLOAK_AUTH_BASE}/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: KEYCLOAK_CLIENT_ID,
    }).toString(),
  });
  if (!tokenResponse.ok) {
    throw new Error(`Quick Resto (Keycloak): token exchange failed (${tokenResponse.status})`);
  }
  const tokenText = await tokenResponse.text();
  let tokenPayload: {
    access_token?: string;
    expires_in?: number | string;
  } = {};
  try {
    tokenPayload = JSON.parse(tokenText) as typeof tokenPayload;
  } catch {
    // Некорректный ответ не включаем в ошибку: в нём могут быть секреты.
  }
  if (typeof tokenPayload.access_token !== "string" || !tokenPayload.access_token.trim()) {
    throw new Error(
      `Quick Resto (Keycloak): token exchange не вернул access_token (статус ${tokenResponse.status})`,
    );
  }

  const expiresIn =
    typeof tokenPayload.expires_in === "number"
      ? tokenPayload.expires_in
      : typeof tokenPayload.expires_in === "string" && tokenPayload.expires_in.trim()
        ? Number(tokenPayload.expires_in)
        : null;

  return {
    authorization: `Bearer ${tokenPayload.access_token}`,
    expiresInSeconds: Number.isFinite(expiresIn) ? expiresIn : null,
    status: tokenResponse.status,
  };
}

export async function callQuickRestoBackOfficeData<T>(input: {
  layerName: string;
  baseUrl?: string | null;
  /** Authorization-заголовок сессии: «Bearer <access_token>» из Keycloak-флоу. */
  authorization: string;
  path: string;
  query?: Record<string, string | number | (string | number)[] | null | undefined>;
  body?: unknown;
}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(input.query ?? {})) {
    if (value === null || value === undefined || value === "") continue;
    if (Array.isArray(value)) value.forEach(item => params.append(key,String(item)));
    else params.set(key, String(value));
  }
  const origin = buildQuickRestoBackOfficeOrigin(input);
  const url = `${origin}/platform/data/${input.path}${params.size > 0 ? `?${params.toString()}` : ""}`;
  const response = await fetchQuickRestoData(url, {
    method: input.body === undefined ? "GET" : "POST",
    headers: {
      Accept: "application/json, text/plain, */*",
      Connection: "keep-alive",
      "Content-Type": "application/json; charset=UTF-8",
      Authorization: input.authorization,
      Origin: origin,
      Referer: `${origin}/`,
    },
    body: input.body === undefined ? undefined : JSON.stringify(input.body),
    cache: "no-store",
    redirect: "manual",
  });

  if (
    response.status === 401 ||
    response.status === 403 ||
    (response.status >= 300 && response.status < 400)
  ) {
    throwQuickRestoBackOfficeAuthError(response.status);
  }

  if (!response.ok) {
    const body = await response.text();
    throw new Error(quickRestoErrorMessage(response.status, body));
  }

  const text = await response.text();
  if (!text.trim()) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as T;
  }
}

/**
 * Карточка блюда из бэк-офиса — с фото. Публичный API и чтение без className
 * фото не отдают: поля `images` и `wlcrmMedia` приходят, только когда класс
 * указан явно (проверено на проде 25.11.2026, блюдо 2867).
 */
export function readDishBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  /** Authorization-заголовок сессии: «Bearer <access_token>». */
  authorization: string;
  id: number;
}): Promise<unknown> {
  return callQuickRestoBackOfficeData<unknown>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: `${DISH_MODULE}/read`,
    query: { id: input.id, className: DISH_CLASS },
  });
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Класс документа инвентаризации, который QR возвращает в ответах и принимает
 * при create. NB: он отличается от `INVENTORY_DOCUMENT_UPDATE_CLASS`
 * (`…document.InventoryDocument2`) — при create второй вариант отвечает 400
 * «entityNotFound». Проверено на проде 2026-08-26.
 */
const INVENTORY_DOCUMENT_CREATE_CLASS =
  "ru.edgex.quickresto.modules.warehouse.inventory.document.v2.InventoryDocument";

const INVENTORY_ITEMS_OWNER_CLASS =
  "ru.edgex.quickresto.modules.warehouse.inventory.document.v2.InventoryDocument";

/**
 * Создать акт инвентаризации на заданную дату.
 *
 * Public API для этого не годится: `update` без objectId отвечает 400
 * «Entity with id null does not exist». Работает только backoffice-эндпоинт
 * `warehouse.inventory.document.v2/create`. Акт создаётся ПУСТЫМ — позиции
 * добавляются отдельно (`createInventoryItemBackOffice`).
 *
 * Вызывающий код обязан быть идемпотентным: запомнить id созданного акта и при
 * повторе продолжать, а не создавать второй. Пустой акт после сбоя убирается
 * `removeInventoryDocumentBackOffice` (DELETE с телом).
 */
export async function createInventoryDocumentBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  /** Authorization-заголовок сессии: «Bearer <access_token>». */
  authorization: string;
  storeId: number;
  /** Дата акта в миллисекундах. QR трактует её в таймзоне заведения. */
  invoiceDate: number;
  /**
   * Параметр `timeZone` (`backOfficeTimeZoneParam` из act-date): QR сдвигает
   * `invoiceDate` на разницу с поясом заведения. С −180 для Москвы дата
   * сохраняется ровно как прислана (проверено на проде 27.11.2026).
   */
  timeZoneOffset: number;
  comment?: string | null;
}) {
  // Номер акта create сам не ставит: без него акт приходит с
  // documentNumber "" (проверено на проде 27.11.2026). Интерфейс Quick Resto
  // берёт следующий номер из preinit — делаем так же. Сбой preinit не должен
  // мешать созданию: акт без номера лучше, чем никакого.
  let documentNumber = "";
  try {
    documentNumber = await preinitInventoryDocumentNumberBackOffice(input);
  } catch (error) {
    console.warn("[createInventoryDocumentBackOffice] preinit не вернул номер акта", error);
  }
  return callQuickRestoBackOfficeData<QuickRestoInventoryDocument2>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: "warehouse.inventory.document.v2/create",
    query: {
      regTime: Date.now(),
      businessDayOffsetInMs: 32_400_000,
      timeZone: input.timeZoneOffset,
    },
    body: {
      className: INVENTORY_DOCUMENT_CREATE_CLASS,
      store: { id: input.storeId, className: STORE_CLASS },
      invoiceDate: input.invoiceDate,
      comment: input.comment ?? "",
      ...(documentNumber ? { documentNumber } : {}),
    },
  });
}

/** PDF «Итоги» проведённого акта инвентаризации из back-office. */
export async function downloadInventoryResultsPdfBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  authorization: string;
  documentId: number;
}): Promise<Blob> {
  const origin = buildQuickRestoBackOfficeOrigin(input);
  const params = encodeURIComponent(
    JSON.stringify({
      actionName: "inventoryResults",
      data: { start: 0, count: 150, mode: "previous30Days", timeZone: 0 },
      ids: [input.documentId],
    }),
  );
  const url = `${origin}/platform/report/warehouse.inventory.document.v2/?${params}`;
  const response = await fetchQuickRestoData(url, {
    method: "GET",
    headers: {
      Accept: "application/pdf, */*",
      Authorization: input.authorization,
    },
    cache: "no-store",
    redirect: "manual",
  });
  if (
    response.status === 401 ||
    response.status === 403 ||
    (response.status >= 300 && response.status < 400)
  ) {
    throwQuickRestoBackOfficeAuthError(response.status);
  }
  if (!response.ok) {
    throw new Error(quickRestoErrorMessage(response.status, await response.text()));
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const magic = String.fromCharCode(...bytes.slice(0, 4));
  if (magic !== "%PDF") throw new Error("Quick Resto не отдал PDF акта");
  return new Blob([bytes], { type: "application/pdf" });
}

/**
 * Следующий номер акта («СВ397») — то, что интерфейс Quick Resto подставляет в
 * карточку нового акта. Только чтение: номер не резервируется, повторный вызов
 * отдаёт тот же (проверено на проде 27.11.2026).
 */
export async function preinitInventoryDocumentNumberBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  authorization: string;
}): Promise<string> {
  const draft = await callQuickRestoBackOfficeData<{ documentNumber?: unknown }>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: "warehouse.inventory.document.v2/preinit",
    query: { className: INVENTORY_DOCUMENT_CREATE_CLASS },
  });
  const value = draft && typeof draft === "object" ? draft.documentNumber : null;
  return typeof value === "string" ? value.trim() : "";
}

/** Поля строки акта, которые принадлежат КОНКРЕТНОЙ строке, а не товару. */
const INVENTORY_ITEM_ROW_FIELDS = [
  "id",
  "hash",
  "version",
  "seqNumber",
  "_Level",
  "_Locked",
  "transient",
  "historical",
  "permanent",
  "delta",
  "differenceCost",
  "amountAtStore",
  "storeQuantity",
  "storeQuantityKg",
  "amountTotal",
  "effectiveAmount",
  "actualAmount",
  "costPriceSum",
  "costPriceSumKg",
] as const;

/**
 * Добавить позицию в акт по образцу строки другого акта (raw_payload).
 *
 * Служебные поля исходной строки вычищаются: расчётный остаток, разницу и
 * себестоимость Quick Resto посчитает сам — уже на дату нового акта. Ровно это
 * и нужно акту пересчёта.
 */
export async function createInventoryItemBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  /** Authorization-заголовок сессии: «Bearer <access_token>». */
  authorization: string;
  documentId: number;
  /** Строка-образец: raw_payload позиции исходного акта. */
  sample: QuickRestoInventoryItem2;
  actualAmount?: number;
}) {
  const sample = cloneJson(input.sample) as Record<string, unknown>;
  for (const field of INVENTORY_ITEM_ROW_FIELDS) delete sample[field];

  return callQuickRestoBackOfficeData<QuickRestoInventoryItem2>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: "warehouse.inventory.items/create",
    query: {
      ownerContextId: input.documentId,
      ownerContextClassName: INVENTORY_ITEMS_OWNER_CLASS,
      regTime: Date.now(),
      businessDayOffsetInMs: 32_400_000,
      timeZone: new Date().getTimezoneOffset(),
    },
    body: { ...sample, actualAmount: input.actualAmount ?? 0 },
  });
}

/**
 * Удалить позицию из акта и удалить сам акт.
 *
 * Обе операции — `DELETE` на `<module>/remove` **с телом** (полный объект) и с
 * `regTime`. Именно так это делает интерфейс Quick Resto; без тела эндпоинт
 * отвечает «Object doesn't exist», а POST — 405. Отдельного `/delete` нет.
 */
export async function callQuickRestoBackOfficeRemove<T>(input: {
  layerName: string;
  baseUrl?: string | null;
  /** Authorization-заголовок сессии: «Bearer <access_token>». */
  authorization: string;
  path: string;
  query: Record<string, string | number | null | undefined>;
  body: unknown;
}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(input.query)) {
    if (value === null || value === undefined || value === "") continue;
    params.set(key, String(value));
  }
  const origin = buildQuickRestoBackOfficeOrigin(input);
  const url = `${origin}/platform/data/${input.path}?${params.toString()}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), QUICK_RESTO_REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(url, {
      method: "DELETE",
      headers: {
        Accept: "application/json, text/plain, */*",
        Connection: "keep-alive",
        "Content-Type": "application/json; charset=UTF-8",
        Origin: origin,
        Referer: `${origin}/`,
        Authorization: input.authorization,
      },
      body: JSON.stringify(input.body),
      cache: "no-store",
      redirect: "manual",
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`Quick Resto back-office request timed out after ${QUICK_RESTO_REQUEST_TIMEOUT_MS / 1000}s`);
    }
    throwQuickRestoNetworkError(url, error);
  } finally {
    clearTimeout(timeout);
  }

  if (
    response.status === 401 ||
    response.status === 403 ||
    (response.status >= 300 && response.status < 400)
  ) {
    throwQuickRestoBackOfficeAuthError(response.status);
  }
  if (!response.ok) {
    const body = await response.text();
    throw new Error(quickRestoErrorMessage(response.status, body));
  }
  const text = await response.text();
  if (!text.trim()) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as T;
  }
}

/** Удалить позицию из акта инвентаризации. */
export async function removeInventoryItemBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  /** Authorization-заголовок сессии: «Bearer <access_token>». */
  authorization: string;
  documentId: number;
  /** Полный объект позиции — QR принимает его телом запроса. */
  item: QuickRestoInventoryItem2;
}) {
  const rawHash = (input.item as Record<string, unknown>).hash;
  return callQuickRestoBackOfficeRemove<unknown>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: "warehouse.inventory.items/remove",
    query: {
      ownerContextId: input.documentId,
      ownerContextClassName: INVENTORY_ITEMS_OWNER_CLASS,
      regTime: Date.now(),
      hash: typeof rawHash === "string" || typeof rawHash === "number" ? rawHash : undefined,
      businessDayOffsetInMs: 32_400_000,
      timeZone: -180,
    },
    body: input.item,
  });
}

/** Удалить акт инвентаризации целиком (нужен для отката незавершённого переноса). */
export async function removeInventoryDocumentBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  /** Authorization-заголовок сессии: «Bearer <access_token>». */
  authorization: string;
  document: QuickRestoInventoryDocument2;
}) {
  return callQuickRestoBackOfficeRemove<unknown>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: "warehouse.inventory.document.v2/remove",
    query: {
      mode: "previous30Days",
      regTime: Date.now(),
      contextModule: "warehouse.inventory.items",
      businessDayOffsetInMs: 32_400_000,
      timeZone: -180,
    },
    body: { ...input.document, className: INVENTORY_DOCUMENT_CREATE_CLASS },
  });
}

/** Массивы позиций в объекте акта: в back-office позиции — отдельные сущности
 *  (`warehouse.inventory.items`), шапку акта сохраняем без них. */
const INVENTORY_DOCUMENT_ITEM_ARRAYS = [
  "effectedItems",
  "prefabricatedItems",
  "disassembledItems",
] as const;

/**
 * Акт инвентаризации из бэк-офиса — целиком, как его открывает интерфейс
 * Quick Resto: с `version`, автором, `processingState`, дата — в мс. Public
 * `read` этих полей не отдаёт, поэтому для записи шапки акта он не годится.
 * Позиций в ответе нет. Проверено на проде 27.11.2026 (акт 10954).
 */
export function readInventoryDocumentBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  /** Authorization-заголовок сессии: «Bearer <access_token>». */
  authorization: string;
  id: number;
}) {
  return callQuickRestoBackOfficeData<QuickRestoInventoryDocumentBackOffice>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: "warehouse.inventory.document.v2/read",
    query: { id: input.id, className: INVENTORY_DOCUMENT_CREATE_CLASS },
  });
}

/** Шапка акта из бэк-офиса: поля, на которые опирается код, остальное — как есть. */
export type QuickRestoInventoryDocumentBackOffice = Record<string, unknown> & {
  id?: number;
  version?: number;
  invoiceDate?: number | string | null;
  processed?: boolean | null;
  processingState?: string | null;
};

/**
 * Сменить дату (`invoiceDate`) непроведённого акта.
 *
 * Back-office `warehouse.inventory.document.v2/update` — тот же вызов, которым
 * шапку акта сохраняет интерфейс Quick Resto (проверено на проде 27.11.2026,
 * акт СВ396: дата сменилась, позиции и введённые количества не тронуты,
 * расчётные остатки пересчитались): тело — акт целиком из
 * back-office `read` с новой датой плюс `original_entity_sent` (как у
 * `items/update`). Позиций в нём нет, этим вызовом они не меняются. Расчётный
 * остаток Quick Resto после этого считает на новую дату — позиции нужно
 * перечитать.
 */
export async function updateInventoryDocumentDateBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  /** Authorization-заголовок сессии: «Bearer <access_token>». */
  authorization: string;
  /** Акт из `readInventoryDocumentBackOffice`. */
  document: QuickRestoInventoryDocumentBackOffice;
  /** Новая дата акта в миллисекундах. */
  invoiceDate: number;
  /**
   * Смещение пояса заведения в формате `getTimezoneOffset` (Москва → −180).
   * Quick Resto сдвигает `invoiceDate` на разницу между ним и поясом
   * заведения: с `new Date().getTimezoneOffset()` сервера в UTC дата
   * сохраняется на 3 часа раньше (прод, 27.11.2026).
   */
  timeZoneOffset: number;
}) {
  const original = cloneJson(input.document);
  for (const field of INVENTORY_DOCUMENT_ITEM_ARRAYS) delete original[field];
  original.className = INVENTORY_DOCUMENT_CREATE_CLASS;
  const body = {
    ...original,
    invoiceDate: input.invoiceDate,
    original_entity_sent: cloneJson(original),
  };

  return callQuickRestoBackOfficeData<QuickRestoInventoryDocumentBackOffice>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: "warehouse.inventory.document.v2/update",
    query: {
      regTime: Date.now(),
      businessDayOffsetInMs: 32_400_000,
      timeZone: input.timeZoneOffset,
    },
    body,
  });
}

export async function updateInventoryItemBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  authorization: string;
  documentId: number;
  item: QuickRestoInventoryItem2;
  actualAmount: number;
}) {
  const original = cloneJson(input.item);
  const body = {
    ...original,
    actualAmount: input.actualAmount,
    original_entity_sent: cloneJson(original),
  };
  const rawHash = (input.item as Record<string, unknown>).hash;

  return callQuickRestoBackOfficeData<QuickRestoInventoryItem2>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: "warehouse.inventory.items/update",
    query: {
      ownerContextId: input.documentId,
      ownerContextClassName:
        "ru.edgex.quickresto.modules.warehouse.inventory.document.v2.InventoryDocument",
      regTime: Date.now(),
      hash: typeof rawHash === "string" || typeof rawHash === "number" ? rawHash : undefined,
      businessDayOffsetInMs: 32_400_000,
      timeZone: new Date().getTimezoneOffset(),
    },
    body,
  });
}

function backOfficeSelectRows<T>(response: QuickRestoBackOfficeSelectResponse<T>) {
  if (Array.isArray(response)) return { rows: response, total: response.length };
  if (Array.isArray(response.ds)) {
    const rows = response.ds
      .map((row) => {
        if (row && typeof row === "object" && "object" in row) {
          return (row as { object?: T }).object;
        }
        return row as T;
      })
      .filter((row): row is T => Boolean(row));
    return { rows, total: rows.length };
  }
  const rows =
    response.data ??
    response.rows ??
    response.items ??
    response.list ??
    response.result ??
    [];
  const total =
    typeof response.total === "number"
      ? response.total
      : typeof response.totalCount === "number"
        ? response.totalCount
        : typeof response.count === "number"
          ? response.count
          : rows.length;
  return { rows, total };
}

export async function selectInventoryItemsBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  authorization: string;
  documentId: number;
  start?: number;
  count?: number;
  sortField?: string;
  sortOrder?: "asc" | "desc";
}) {
  const response = await callQuickRestoBackOfficeData<
    QuickRestoBackOfficeSelectResponse<QuickRestoInventoryItem2>
  >({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: "warehouse.inventory.items/select",
    query: {
      start: input.start ?? 0,
      count: input.count ?? 150,
      ownerContextId: input.documentId,
      ownerContextClassName:
        "ru.edgex.quickresto.modules.warehouse.inventory.document.v2.InventoryDocument",
      "sortField[]": input.sortField ?? "product",
      "sortOrder[]": input.sortOrder ?? "desc",
      businessDayOffsetInMs: 32_400_000,
      timeZone: new Date().getTimezoneOffset(),
    },
  });

  return backOfficeSelectRows(response);
}

export async function listInventoryItemsBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  authorization: string;
  documentId: number;
  count?: number;
}) {
  const pageSize = Math.max(1, input.count ?? 150);
  const rows: QuickRestoInventoryItem2[] = [];
  // Страховка от бесконечного цикла, если backoffice начнёт отдавать одну и ту
  // же страницу: 200 страниц × 500 = 100 000 позиций, дальше любого реального акта.
  const MAX_PAGES = 200;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { rows: pageRows } = await selectInventoryItemsBackOffice({
      ...input,
      start: page * pageSize,
      count: pageSize,
    });
    rows.push(...pageRows);
    // Признак конца — неполная страница. По `total` останавливаться нельзя:
    // для ответа в форме `{ds: [...]}` (и для голого массива) backOfficeSelectRows
    // выводит total из длины ТЕКУЩЕЙ страницы, поэтому после первой полной
    // страницы условие `rows.length >= total` срабатывало всегда — акт длиннее
    // pageSize молча обрезался, а «лишние» строки затем удалялись как stale.
    if (pageRows.length < pageSize) break;
  }

  return rows;
}

async function callQuickResto<T>(input: {
  layerName: string;
  login: string;
  password: string;
  path: "list" | "read" | "update";
  moduleName: string;
  className: string;
  objectId?: number;
  body?: unknown;
}): Promise<T> {
  const params = new URLSearchParams({
    moduleName: input.moduleName,
    className: input.className,
  });

  if (input.path === "read") {
    if (typeof input.objectId !== "number") {
      throw new Error("Quick Resto read requires objectId");
    }
    params.set("objectId", String(input.objectId));
  }
  if (input.path === "update" && typeof input.objectId === "number") {
    params.set("objectId", String(input.objectId));
  }

  const url = `${buildBaseUrl(input.layerName)}/${input.path}?${params.toString()}`;
  const headers = {
    ...withAuthHeader(input.login, input.password),
    "Content-Type": "application/json",
  };
  const response = await fetchQuickRestoData(url, {
    method: input.path === "update" || input.body ? "POST" : "GET",
    headers,
    body: input.path === "update" || input.body ? JSON.stringify(input.body) : undefined,
    cache: "no-store",
  });

  if (response.status === 401) {
    throw new Error("Quick Resto auth failed (401)");
  }

  if (!response.ok) {
    const body = await response.text();
    throw new Error(quickRestoErrorMessage(response.status, body));
  }

  return (await response.json()) as T;
}

function quickRestoErrorMessage(status: number, body: string) {
  const text = body
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  const summary = text ? `: ${text.slice(0, 500)}` : "";
  return `Quick Resto вернул ошибку ${status}${summary}`;
}

function throwQuickRestoBackOfficeAuthError(status: number): never {
  if (status === 403) {
    throw new Error(
      "Quick Resto back-office access denied (403): проверьте права пользователя Sheerly Bot",
    );
  }
  // Не включаем ответ сервера в ошибку: он может содержать параметры сессии.
  throw new Error(`Quick Resto back-office auth failed (${status})`);
}

export async function listTableSchemes(input: {
  layerName: string;
  login: string;
  password: string;
}) {
  return callQuickResto<QuickRestoTableScheme[]>({
    ...input,
    path: "list",
    moduleName: TABLE_SCHEME_MODULE,
    className: TABLE_SCHEME_CLASS,
  });
}

export async function readTableScheme(input: {
  layerName: string;
  login: string;
  password: string;
  objectId: number;
}) {
  return callQuickResto<QuickRestoTableScheme>({
    ...input,
    path: "read",
    moduleName: TABLE_SCHEME_MODULE,
    className: TABLE_SCHEME_CLASS,
  });
}

export async function listRoles(input: {
  layerName: string;
  login: string;
  password: string;
}) {
  return callQuickResto<QuickRestoRole[]>({
    ...input,
    path: "list",
    moduleName: ROLE_MODULE,
    className: ROLE_CLASS,
  });
}

export async function readRole(input: {
  layerName: string;
  login: string;
  password: string;
  objectId: number;
}) {
  return callQuickResto<QuickRestoRole>({
    ...input,
    path: "read",
    moduleName: ROLE_MODULE,
    className: ROLE_CLASS,
  });
}

export async function listEmployees(input: {
  layerName: string;
  login: string;
  password: string;
}) {
  return callQuickResto<QuickRestoEmployeeListItem[]>({
    ...input,
    path: "list",
    moduleName: EMPLOYEE_MODULE,
    className: EMPLOYEE_CLASS,
  });
}

export async function readEmployee(input: {
  layerName: string;
  login: string;
  password: string;
  objectId: number;
}) {
  return callQuickResto<QuickRestoEmployeeRead>({
    ...input,
    path: "read",
    moduleName: EMPLOYEE_MODULE,
    className: EMPLOYEE_CLASS,
  });
}

export async function listIngredientGroups(input: {
  layerName: string;
  login: string;
  password: string;
}) {
  return callQuickResto<QuickRestoSingleCategory[]>({
    ...input,
    path: "list",
    moduleName: SINGLE_PRODUCT_MODULE,
    className: SINGLE_CATEGORY_CLASS,
  });
}

export async function readIngredientGroup(input: {
  layerName: string;
  login: string;
  password: string;
  objectId: number;
}) {
  return callQuickResto<QuickRestoSingleCategory>({
    ...input,
    path: "read",
    moduleName: SINGLE_PRODUCT_MODULE,
    className: SINGLE_CATEGORY_CLASS,
  });
}

export async function listIngredients(input: {
  layerName: string;
  login: string;
  password: string;
}) {
  return callQuickResto<QuickRestoSingleProduct[]>({
    ...input,
    path: "list",
    moduleName: SINGLE_PRODUCT_MODULE,
    className: SINGLE_PRODUCT_CLASS,
  });
}

export async function listIngredientTreeItems(input: {
  layerName: string;
  login: string;
  password: string;
}) {
  const [rootItems, nestedItems] = await Promise.all([
    listIngredients(input),
    callQuickResto<QuickRestoStoreItem[]>({
      ...input,
      path: "list",
      moduleName: SINGLE_PRODUCT_MODULE,
      className: SINGLE_PRODUCT_CLASS,
      // Quick Resto's plain list returns only root-level store items. A
      // parentId filter returns the full nested catalog, including categories.
      body: { filters: [{ field: "parentId", operation: "neq", value: "0" }] },
    }),
  ]);

  const byClassAndId = new Map<string, QuickRestoStoreItem>();
  for (const item of [...rootItems, ...nestedItems]) {
    if (typeof item.id !== "number") continue;
    const type = typeof item.className === "string" ? item.className : "unknown";
    byClassAndId.set(`${type}:${item.id}`, item);
  }

  return Array.from(byClassAndId.values());
}

export async function readIngredient(input: {
  layerName: string;
  login: string;
  password: string;
  objectId: number;
}) {
  return callQuickResto<QuickRestoSingleProduct>({
    ...input,
    path: "read",
    moduleName: SINGLE_PRODUCT_MODULE,
    className: SINGLE_PRODUCT_CLASS,
  });
}

// Блюда / полуфабрикаты — плоский list. ВНИМАНИЕ: он отдаёт не товары, а
// корневые КАТЕГОРИИ (проба на живом подключении: 12 объектов DishCategory и
// 4 объекта SemiCategory). Оставлены как есть — на них опирается диагностика.
// Для содержимого нужен listNomenclatureTreeItems ниже.
export async function listDishes(input: {
  layerName: string;
  login: string;
  password: string;
}) {
  return callQuickResto<QuickRestoSingleProduct[]>({
    ...input,
    path: "list",
    moduleName: DISH_MODULE,
    className: DISH_CLASS,
  });
}

export async function listSemiProducts(input: {
  layerName: string;
  login: string;
  password: string;
}) {
  return callQuickResto<QuickRestoSingleProduct[]>({
    ...input,
    path: "list",
    moduleName: SEMIPRODUCT_MODULE,
    className: SEMIPRODUCT_CLASS,
  });
}

/**
 * Полное дерево номенклатуры одного модуля: корневые элементы плюс всё
 * вложенное.
 *
 * Тот же приём, что и в listIngredientTreeItems: плоский list отдаёт только
 * корень, а фильтр `parentId neq 0` возвращает вложенный каталог вместе с
 * категориями. Вынесено в общий фетчер, потому что для блюд и полуфабрикатов
 * нужен ровно он же — модули устроены параллельно.
 *
 * Дедупликация по паре класс+id: один и тот же объект приходит и из корневого
 * списка, и из вложенного, а id уникальны только внутри класса.
 */
async function listNomenclatureTreeItems(input: {
  layerName: string;
  login: string;
  password: string;
  moduleName: string;
  className: string;
}) {
  const { moduleName, className, ...auth } = input;
  const [rootItems, nestedItems] = await Promise.all([
    callQuickResto<QuickRestoStoreItem[]>({ ...auth, path: "list", moduleName, className }),
    callQuickResto<QuickRestoStoreItem[]>({
      ...auth,
      path: "list",
      moduleName,
      className,
      body: { filters: [{ field: "parentId", operation: "neq", value: "0" }] },
    }),
  ]);

  const byClassAndId = new Map<string, QuickRestoStoreItem>();
  for (const item of [...rootItems, ...nestedItems]) {
    if (typeof item.id !== "number") continue;
    const type = typeof item.className === "string" ? item.className : "unknown";
    byClassAndId.set(`${type}:${item.id}`, item);
  }
  return Array.from(byClassAndId.values());
}

export async function listDishTreeItems(input: {
  layerName: string;
  login: string;
  password: string;
}) {
  return listNomenclatureTreeItems({
    ...input,
    moduleName: DISH_MODULE,
    className: DISH_CLASS,
  });
}

export async function listSemiProductTreeItems(input: {
  layerName: string;
  login: string;
  password: string;
}) {
  return listNomenclatureTreeItems({
    ...input,
    moduleName: SEMIPRODUCT_MODULE,
    className: SEMIPRODUCT_CLASS,
  });
}

export async function listModifierTreeItems(input: {
  layerName: string;
  login: string;
  password: string;
}) {
  return listNomenclatureTreeItems({
    ...input,
    moduleName: MODIFIER_MODULE,
    className: MODIFIER_CLASS,
  });
}

/** Классы категорий — чтобы вызывающая сторона отличала категорию от товара. */
export const QUICK_RESTO_CATEGORY_CLASSES = {
  ingredient: SINGLE_CATEGORY_CLASS,
  dish: DISH_CATEGORY_CLASS,
  semi_finished: SEMIPRODUCT_CATEGORY_CLASS,
  modifier: MODIFIER_GROUP_CLASS,
} as const;

export async function listStores(input: {
  layerName: string;
  login: string;
  password: string;
}) {
  return callQuickResto<QuickRestoStore[]>({
    ...input,
    path: "list",
    moduleName: STORE_MODULE,
    className: STORE_CLASS,
  });
}

export async function readStore(input: {
  layerName: string;
  login: string;
  password: string;
  objectId: number;
}) {
  return callQuickResto<QuickRestoStore>({
    ...input,
    path: "read",
    moduleName: STORE_MODULE,
    className: STORE_CLASS,
  });
}

export async function listInventoryDocuments(input: {
  layerName: string;
  login: string;
  password: string;
}) {
  return callQuickResto<QuickRestoInventoryDocument2[]>({
    ...input,
    path: "list",
    moduleName: INVENTORY_DOCUMENT_UPDATE_MODULE,
    className: INVENTORY_DOCUMENT_UPDATE_CLASS,
  });
}

export async function readInventoryDocument(input: {
  layerName: string;
  login: string;
  password: string;
  objectId: number;
}) {
  return callQuickResto<QuickRestoInventoryDocument2>({
    ...input,
    path: "read",
    moduleName: INVENTORY_DOCUMENT_READ_MODULE,
    className: INVENTORY_DOCUMENT_READ_CLASS,
  });
}

/** Warehouse discard reads. This is distinct from inventory count documents. */
export function listDiscardDocuments(input:{layerName:string;login:string;password:string;from:string;to:string}) {
  return callQuickResto<unknown>({...input,path:"list",moduleName:"warehouse.documents.discard",className:"ru.edgex.quickresto.modules.warehouse.documents.discard.DiscardInvoice",body:{filters:[{field:"invoiceDate",operation:"range",value:{since:input.from,till:input.to}}]}});
}
const MARKED_INVOICES = {
  writeoff: {
    moduleName: "warehouse.documents.discard",
    className: "ru.edgex.quickresto.modules.warehouse.documents.discard.DiscardInvoice",
  },
  cooking: {
    moduleName: "warehouse.documents.cooking",
    className: "ru.edgex.quickresto.modules.warehouse.documents.cooking.CookingInvoice",
  },
  processing: {
    moduleName: "warehouse.documents.processing",
    className: "ru.edgex.quickresto.modules.warehouse.documents.processing.ProcessingInvoice",
  },
  supply: {
    moduleName: "warehouse.documents.incoming",
    className: "ru.edgex.quickresto.modules.warehouse.documents.incoming.IncomingInvoice",
  },
} as const;
/**
 * Свои акты по метке в `comment` среди актов с датой `from`…`to` (мс) — публичный `list`. Нужен
 * для актов задним числом: поиск back-office (`findDiscardsByMarkerBackOffice`) видит только
 * последние 30 дней. Комментарий `list` отдаёт, удалённых актов в нём нет (проверено 21.12.2026
 * на октябрьских актах списания и приготовления; у переработки — те же поля и `fromStore`).
 */
export async function listInvoicesByMarker(input: {
  layerName: string;
  login: string;
  password: string;
  kind: keyof typeof MARKED_INVOICES;
  marker: string;
  from: number;
  to: number;
}): Promise<QuickRestoWarehouseInvoice[]> {
  const { layerName, login, password } = input;
  const response = await callQuickResto<unknown>({
    layerName,
    login,
    password,
    path: "list",
    ...MARKED_INVOICES[input.kind],
    body: {
      filters: [
        {
          field: "invoiceDate",
          operation: "range",
          value: { since: new Date(input.from).toISOString(), till: new Date(input.to).toISOString() },
        },
      ],
    },
  });
  // Список приходит массивом или в обёртке `data` (как в `discardListIds`). Непонятный или
  // обрезанный ответ — ошибка, а не «не найдено»: на «не найдено» отправка создала бы второй акт.
  const rows = Array.isArray(response) ? response : (response as { data?: unknown } | null)?.data;
  if (!Array.isArray(rows) || rows.length >= 5000)
    throw new Error("Quick Resto не отдал список актов — проверим ещё раз");
  const wanted = input.marker.replace(/^Sheerly:/, "");
  return (rows as QuickRestoWarehouseInvoice[]).filter(
    (row) => typeof row.comment === "string" && findMarker(row.comment) === wanted,
  );
}
export function readDiscardDocument(input:{layerName:string;login:string;password:string;objectId:number}) {
  return callQuickResto<unknown>({...input,path:"read",moduleName:"warehouse.documents.discard",className:"ru.edgex.quickresto.modules.warehouse.documents.discard.DiscardInvoice"});
}

/**
 * Backoffice-action «провести акт».
 *
 *   POST {origin}/platform/data/warehouse.inventory.document.v2/action
 *        ?businessDayOffsetInMs=32400000&timeZone=0
 *   Headers (минимальный набор, без Origin/Referer/Accept):
 *     Authorization: Bearer <access_token>   ← Keycloak-сессия (флоу loginQuickRestoBackOffice)
 *     Connection: keep-alive
 *     Content-Type: application/json; charset=utf-8
 *
 * Исторически (до перехода QR на Keycloak) Spring требовал здесь ОДНОВРЕМЕННО
 * cookie-сессию и Authorization: Basic с API-creds. После OIDC-миграции
 * идентичность даёт Bearer-токен; Basic в этот же заголовок не помещается
 * (HTTP-заголовок Authorization один), поэтому шлём только Bearer.
 * 401 означает истёкший токен и запускает повторный вход; 403 означает
 * недостаточные права пользователя. Ответы auth-ошибок не включаем в логи.
 */
export async function processInventoryDocumentBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  /** Authorization-заголовок сессии: «Bearer <access_token>». */
  authorization: string;
  documentId: number;
}) {
  return runDocumentAction(INVENTORY_ACTION_MODULE, input, "process");
}

/**
 * Backoffice-action «распровести акт» — кнопка «Отменить проведение» в
 * интерфейсе Quick Resto (право `action_cancel`). Тот же вызов, что и
 * проведение, с `actionName: "unprocess"`. Проверено на проде 27.11.2026 на
 * пустом тестовом акте: ответ 200, сразу после него акт `processed: false` с
 * `processingState: "CANCELLING"`, через секунду — UNPROCESSED. Остатки склада
 * Quick Resto пересчитывает сам, как при отмене проведения из интерфейса.
 */
export async function unprocessInventoryDocumentBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  /** Authorization-заголовок сессии: «Bearer <access_token>». */
  authorization: string;
  documentId: number;
  /**
   * `backOfficeTimeZoneParam` пояса заведения — как у остальных записей акта.
   * Хранимую дату действие не меняет ни с 0, ни с −180 (проверено на проде
   * 28.11.2026, тестовые акты 10975 и 10977); с 0 только дата в самом ответе
   * приходит сдвинутой на +3 ч.
   */
  timeZoneOffset: number;
}) {
  return runDocumentAction(INVENTORY_ACTION_MODULE, input, "unprocess");
}

const INVENTORY_ACTION_MODULE = "warehouse.inventory.document.v2";

/** Действие над документом (`<модуль>/action`): проведение и его отмена. */
async function runDocumentAction(
  module: string,
  input: {
    layerName: string;
    baseUrl?: string | null;
    authorization: string;
    documentId: number;
    /** Без него — 0, как исторически шлёт проведение. */
    timeZoneOffset?: number;
  },
  actionName: "process" | "unprocess",
) {
  const timeZone = input.timeZoneOffset ?? 0;
  const origin = buildQuickRestoBackOfficeOrigin(input);
  const url =
    `${origin}/platform/data/${module}/action` +
    `?businessDayOffsetInMs=32400000&timeZone=${timeZone}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), QUICK_RESTO_REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: input.authorization,
        Connection: "keep-alive",
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({
        actionName,
        ids: [input.documentId],
        data: {
          start: 0,
          count: 150,
          mode: "previous30Days",
          sortField: ["invoiceDate"],
          sortOrder: ["desc"],
          timeZone,
        },
      }),
      cache: "no-store",
      redirect: "manual",
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(
        `Quick Resto back-office request timed out after ${QUICK_RESTO_REQUEST_TIMEOUT_MS / 1000}s`,
      );
    }
    throwQuickRestoNetworkError(url, error);
  } finally {
    clearTimeout(timeoutId);
  }

  if (
    response.status === 401 ||
    response.status === 403 ||
    (response.status >= 300 && response.status < 400)
  ) {
    throwQuickRestoBackOfficeAuthError(response.status);
  }
  if (!response.ok) {
    const body = await response.text();
    throw new Error(quickRestoErrorMessage(response.status, body));
  }
  const text = await response.text();
  if (!text.trim()) return {} as unknown;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text as unknown;
  }
}

export async function updateInventoryDocument(input: {
  layerName: string;
  login: string;
  password: string;
  document: QuickRestoInventoryDocument2;
}) {
  return callQuickResto<QuickRestoInventoryDocument2>({
    layerName: input.layerName,
    login: input.login,
    password: input.password,
    path: "update",
    moduleName: INVENTORY_DOCUMENT_UPDATE_MODULE,
    className: INVENTORY_DOCUMENT_UPDATE_CLASS,
    objectId: input.document.id,
    body: input.document,
  });
}

// ---------------------------------------------------------------------------
// Акты списания (warehouse.documents.discard). Тела и поведение проверены на
// проде 2026-12-19 (тестовый акт АС2486): docs/quickresto-integration.md,
// «Операции над актом списания (backoffice)». Тела строит src/lib/stock/acts/qr-body.ts.
// ---------------------------------------------------------------------------

const DISCARD_MODULE = "warehouse.documents.discard";
const DISCARD_ITEMS_MODULE = "warehouse.documents.items.discard";
const DISCARD_INVOICE_CLASS =
  "ru.edgex.quickresto.modules.warehouse.documents.discard.DiscardInvoice";
const DISCARD_REASON_MODULE = "core.dictionaries.orderdiscardreasons";
const DISCARD_REASON_CLASS =
  "ru.edgex.quickresto.modules.core.dictionaries.orderdiscardreasons.OrderDiscardReason";

type BackOfficeAuth = {
  layerName: string;
  baseUrl?: string | null;
  /** Authorization-заголовок сессии: «Bearer <access_token>». */
  authorization: string;
  /** Смещение пояса заведения (`backOfficeTimeZoneParam`, Москва → −180). */
  timeZoneOffset: number;
};

/** Строка складского документа: позиция списания или выход приготовления. */
export type QuickRestoWarehouseItem = Record<string, unknown> & {
  id: number;
  product?: { id?: number } | null;
  actualAmount?: number | null;
  storeQuantity?: number | null;
  costPrice?: number | null;
};

/**
 * Шапка складского документа (акт списания, акт приготовления). Строк в back-office
 * `read` и `select` нет.
 */
export type QuickRestoWarehouseInvoice = Record<string, unknown> & {
  id: number;
  version: number;
  documentNumber?: string | null;
  processed?: boolean | null;
  processingState?: string | null;
  deleted?: boolean | null;
  comment?: string | null;
  invoiceItems?: QuickRestoWarehouseItem[];
};

/** Документ со строками (их читают `readDiscardInvoiceBackOffice`, `readCookingInvoiceBackOffice`). */
export type QuickRestoWarehouseInvoiceWithItems = QuickRestoWarehouseInvoice & {
  invoiceItems: QuickRestoWarehouseItem[];
};

function discardWriteQuery(timeZoneOffset: number) {
  return {
    regTime: Date.now(),
    businessDayOffsetInMs: 32_400_000,
    timeZone: timeZoneOffset,
  };
}

/** Следующий номер документа («АС2486», «ПР799»). Не резервирует: повтор отдаёт тот же номер. */
async function preinitNumberBackOffice(
  input: { layerName: string; baseUrl?: string | null; authorization: string },
  module: string,
  className: string,
): Promise<string> {
  const draft = await callQuickRestoBackOfficeData<{ documentNumber?: unknown }>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: `${module}/preinit`,
    query: { className },
  });
  const value = draft && typeof draft === "object" ? draft.documentNumber : null;
  return typeof value === "string" ? value.trim() : "";
}

/** Следующий номер акта списания («АС2486»). */
export function preinitDiscardNumberBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  authorization: string;
}): Promise<string> {
  return preinitNumberBackOffice(input, DISCARD_MODULE, DISCARD_INVOICE_CLASS);
}

async function createInvoiceBackOffice(
  input: BackOfficeAuth & { body: object },
  module: string,
  label: string,
): Promise<{ id: number; documentNumber: string }> {
  const created = await callQuickRestoBackOfficeData<QuickRestoWarehouseInvoice>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: `${module}/create`,
    query: { mode: "previous30Days", ...discardWriteQuery(input.timeZoneOffset) },
    body: input.body,
  });
  if (!created || typeof created.id !== "number") {
    throw new Error(`Quick Resto не вернул номер созданного ${label}`);
  }
  return { id: created.id, documentNumber: String(created.documentNumber ?? "") };
}

/** Создать акт списания (шапка). `body` — `discardInvoiceBody` из qr-body.ts. */
export function createDiscardInvoiceBackOffice(
  input: BackOfficeAuth & { body: object },
): Promise<{ id: number; documentNumber: string }> {
  return createInvoiceBackOffice(input, DISCARD_MODULE, "акта списания");
}

/**
 * Добавить строку в акт списания. `body` — `discardItemBody`. Ответ несёт и остаток на
 * дату акта (`storeQuantity`) с себестоимостью, но «было → станет» берётся из `read`
 * документа. Паузу между строками держит очередь клиента; 429 на create не повторяется.
 */
export function createDiscardItemBackOffice(
  input: BackOfficeAuth & { documentId: number; body: object },
): Promise<{ id: number; storeQuantity: number | null; costPrice: number | null }> {
  return createItemBackOffice(input, DISCARD_ITEMS_MODULE, DISCARD_INVOICE_CLASS, "акта списания");
}

async function createItemBackOffice(
  input: BackOfficeAuth & { documentId: number; body: object },
  itemsModule: string,
  ownerClassName: string,
  label: string,
): Promise<{ id: number; storeQuantity: number | null; costPrice: number | null }> {
  if ((input.body as { measureUnit?: unknown }).measureUnit == null) {
    throw new Error("У товара в Quick Resto не указана единица измерения — строку акта не отправить");
  }
  const created = await callQuickRestoBackOfficeData<QuickRestoWarehouseItem>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: `${itemsModule}/create`,
    query: {
      ownerContextId: input.documentId,
      ownerContextClassName: ownerClassName,
      ...discardWriteQuery(input.timeZoneOffset),
    },
    body: input.body,
  });
  if (!created || typeof created.id !== "number") {
    throw new Error(`Quick Resto не вернул созданную строку ${label}`);
  }
  const num = (value: unknown) => (typeof value === "number" ? value : null);
  return {
    id: created.id,
    storeQuantity: num(created.storeQuantity),
    costPrice: num(created.costPrice),
  };
}

/** Строки документа из `<модуль>/select` с контекстом владельца (back-office `read` их не отдаёт). */
async function listOwnedRowsBackOffice<T>(
  input: BackOfficeAuth & { documentId: number },
  module: string,
  ownerClassName: string,
): Promise<T[]> {
  const pageSize = 150;
  const { rows } = await scanPages<T>(
    async (start) => {
      const response = await callQuickRestoBackOfficeData<
        QuickRestoBackOfficeSelectResponse<T>
      >({
        layerName: input.layerName,
        baseUrl: input.baseUrl,
        authorization: input.authorization,
        path: `${module}/select`,
        query: {
          start,
          count: pageSize,
          ownerContextId: input.documentId,
          ownerContextClassName: ownerClassName,
          businessDayOffsetInMs: 32_400_000,
          timeZone: input.timeZoneOffset,
        },
      });
      return backOfficeSelectRows(response).rows;
    },
    { pageSize, maxPages: 100 },
  );
  return rows;
}

function listDiscardItemsBackOffice(
  input: BackOfficeAuth & { documentId: number },
): Promise<QuickRestoWarehouseItem[]> {
  return listOwnedRowsBackOffice<QuickRestoWarehouseItem>(input, DISCARD_ITEMS_MODULE, DISCARD_INVOICE_CLASS);
}

/** Шапка документа из back-office `read` — без строк; признак `deleted` достоверен только здесь. */
function readHeaderBackOffice(
  input: BackOfficeAuth & { documentId: number },
  module: string,
  className: string,
): Promise<QuickRestoWarehouseInvoice> {
  return callQuickRestoBackOfficeData<QuickRestoWarehouseInvoice>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: `${module}/read`,
    query: { id: input.documentId, className },
  });
}

function readDiscardHeaderBackOffice(
  input: BackOfficeAuth & { documentId: number },
): Promise<QuickRestoWarehouseInvoice> {
  return readHeaderBackOffice(input, DISCARD_MODULE, DISCARD_INVOICE_CLASS);
}

/** Акт списания целиком: шапка из `read` и строки из `items.discard/select`. */
export async function readDiscardInvoiceBackOffice(
  input: BackOfficeAuth & { documentId: number },
): Promise<QuickRestoWarehouseInvoiceWithItems> {
  const [header, items] = await Promise.all([
    readDiscardHeaderBackOffice(input),
    listDiscardItemsBackOffice(input),
  ]);
  return { ...header, invoiceItems: items };
}

/**
 * Найти свои акты по метке в `comment` (`marker` — «Sheerly:<id акта>» из
 * `actMarker` или просто id). Акт Sheerly может уйти несколькими документами
 * (склад × причина) с одной меткой — возвращаются все. Серверного фильтра по
 * комментарию нет: идём по окну «30 дней» страницами по 150 от новых к старым и
 * сравниваем у себя; `since` (мс) — граница, глубже которой не смотрим. Удалённые
 * акты в select не попадают. Шапки без строк — строки читает `readDiscardInvoiceBackOffice`.
 *
 * Если окно не удалось пройти до `since` (упёрлись в потолок страниц) — ошибка, а
 * не «не найдено»: на «не найдено» отправка создала бы второй акт.
 */
export function findDiscardsByMarkerBackOffice(
  input: BackOfficeAuth & { marker: string; since: number },
): Promise<QuickRestoWarehouseInvoice[]> {
  return findByMarkerBackOffice(input, DISCARD_MODULE, "акты списания");
}

async function findByMarkerBackOffice(
  input: BackOfficeAuth & { marker: string; since: number },
  module: string,
  label: string,
): Promise<QuickRestoWarehouseInvoice[]> {
  const wanted = input.marker.replace(/^Sheerly:/, "");
  const pageSize = 150;
  const found: QuickRestoWarehouseInvoice[] = [];
  const { stopped } = await scanPages<QuickRestoWarehouseInvoice>(
    async (start) => {
      const response = await callQuickRestoBackOfficeData<
        QuickRestoBackOfficeSelectResponse<QuickRestoWarehouseInvoice>
      >({
        layerName: input.layerName,
        baseUrl: input.baseUrl,
        authorization: input.authorization,
        path: `${module}/select`,
        query: {
          start,
          count: pageSize,
          mode: "previous30Days",
          "sortField[]": "invoiceDate",
          "sortOrder[]": "desc",
          businessDayOffsetInMs: 32_400_000,
          timeZone: input.timeZoneOffset,
        },
      });
      return backOfficeSelectRows(response).rows;
    },
    {
      pageSize,
      maxPages: 100,
      onPage: (rows) => {
        for (const row of rows) {
          const comment = typeof row.comment === "string" ? row.comment : null;
          if (comment && findMarker(comment) === wanted) found.push(row);
        }
        // Страницы идут от новых к старым: дошли до границы `since` — глубже искать нечего.
        const oldest = rows[rows.length - 1]?.invoiceDate;
        return typeof oldest === "number" && oldest < input.since;
      },
    },
  );
  if (stopped === "cap") {
    throw new Error(`Не удалось просмотреть ${label} Quick Resto до конца — проверим ещё раз позже`);
  }
  return found;
}

const NOMENCLATURE_MODULE_BY_CLASS: Record<string, string> = {
  [SINGLE_PRODUCT_CLASS]: SINGLE_PRODUCT_MODULE,
  [SEMIPRODUCT_CLASS]: SEMIPRODUCT_MODULE,
  [DISH_CLASS]: DISH_MODULE,
  [MODIFIER_CLASS]: MODIFIER_MODULE,
};

/**
 * Товар номенклатуры из бэк-офиса (ингредиент, полуфабрикат, блюдо, модификатор) — объект для
 * строки акта, когда в каталоге Sheerly его нет.
 */
export async function readNomenclatureItemBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  authorization: string;
  className: string;
  id: number;
}): Promise<unknown> {
  const moduleName = NOMENCLATURE_MODULE_BY_CLASS[input.className];
  if (!moduleName) throw new Error("Неизвестный вид товара Quick Resto");
  return callQuickRestoBackOfficeData<unknown>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: `${moduleName}/read`,
    query: { id: input.id, className: input.className },
  });
}

/**
 * Сменить корреспондента акта на сотрудника (кто списывает). Тело — свежий
 * back-office `read` с `customerType:"EMPLOYEE"`, `operator`, `customerName` =
 * короткое имя, `discardReason:null` и `original_entity_sent` (как у
 * `items/update`). Строк в теле нет и быть не должно.
 */
export async function updateDiscardCustomerBackOffice(
  input: BackOfficeAuth & {
    document: QuickRestoWarehouseInvoice;
    employee: { externalId: number; shortName: string };
  },
): Promise<void> {
  const original = cloneJson(input.document) as Record<string, unknown>;
  delete original.invoiceItems;
  const body = {
    ...original,
    customerType: "EMPLOYEE",
    operator: { id: input.employee.externalId, className: EMPLOYEE_CLASS },
    customerName: input.employee.shortName,
    discardReason: null,
    original_entity_sent: cloneJson(original),
  };
  await callQuickRestoBackOfficeData<unknown>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: `${DISCARD_MODULE}/update`,
    query: discardWriteQuery(input.timeZoneOffset),
    body,
  });
}

/**
 * Вернуть акту корреспондента «Особый» с причиной (после того как плательщик «Один
 * сотрудник» сменился на другого). Тот же путь `update`, что у
 * `updateDiscardCustomerBackOffice`: свежий back-office `read`, `customerType:"SPECIAL"`,
 * `operator:null`, `customerName` = описание причины, `discardReason` — объект причины
 * (как при создании), `original_entity_sent`. На проде не проверялось (Task 0 проверял
 * только переход на сотрудника).
 */
export async function restoreDiscardSpecialBackOffice(
  input: BackOfficeAuth & {
    document: QuickRestoWarehouseInvoice;
    reason: { description: string; raw: unknown };
  },
): Promise<void> {
  const original = cloneJson(input.document) as Record<string, unknown>;
  delete original.invoiceItems;
  const body = {
    ...original,
    customerType: "SPECIAL",
    operator: null,
    customerName: input.reason.description,
    discardReason: cloneJson(input.reason.raw),
    original_entity_sent: cloneJson(original),
  };
  await callQuickRestoBackOfficeData<unknown>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: `${DISCARD_MODULE}/update`,
    query: discardWriteQuery(input.timeZoneOffset),
    body,
  });
}

/** Провести акт списания. Остатки Quick Resto пересчитывает сам. */
export async function processDiscardInvoiceBackOffice(
  input: BackOfficeAuth & { documentId: number },
) {
  return runDocumentAction(DISCARD_MODULE, input, "process");
}

/** Отменить проведение акта списания. */
export async function unprocessDiscardInvoiceBackOffice(
  input: BackOfficeAuth & { documentId: number },
) {
  return runDocumentAction(DISCARD_MODULE, input, "unprocess");
}

/** Удалить документ (мягко, вместе со строками). `document` — свежий back-office `read`. */
function removeInvoiceBackOffice(
  input: BackOfficeAuth & { document: QuickRestoWarehouseInvoice },
  module: string,
  itemsModule: string,
) {
  const body = cloneJson(input.document) as Record<string, unknown>;
  delete body.invoiceItems;
  delete body.components;
  return callQuickRestoBackOfficeRemove<unknown>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: `${module}/remove`,
    query: {
      mode: "previous30Days",
      contextModule: itemsModule,
      ...discardWriteQuery(input.timeZoneOffset),
    },
    body,
  });
}

/** Удалить акт списания (мягко, вместе со строками). `document` — свежий back-office `read`. */
export function removeDiscardInvoiceBackOffice(
  input: BackOfficeAuth & { document: QuickRestoWarehouseInvoice },
) {
  return removeInvoiceBackOffice(input, DISCARD_MODULE, DISCARD_ITEMS_MODULE);
}

// ---------------------------------------------------------------------------
// Акты приготовления (warehouse.documents.cooking) и техкарта. Тела и поведение
// проверены на проде 2026-12-20 (тестовый акт ПР799): docs/quickresto-integration.md.
// Тела строит src/lib/stock/acts/qr-body.ts.
// ---------------------------------------------------------------------------

const COOKING_MODULE = "warehouse.documents.cooking";
const COOKING_ITEMS_MODULE = "warehouse.documents.items.cooking";
const COOKING_COMPONENTS_MODULE = "warehouse.documents.items.cooking.components";
const COOKING_INVOICE_CLASS =
  "ru.edgex.quickresto.modules.warehouse.documents.cooking.CookingInvoice";
const ROUTECARD_MODULE = "warehouse.nomenclature.routecard";

/** Строка расхода акта приготовления (`items.cooking.components/select`). */
export type QuickRestoCookingComponent = Record<string, unknown> & {
  product?: { id?: number } | null;
  actualAmount?: number | null;
};

/** Акт приготовления: шапка, строки выхода и строки расхода по техкарте. */
export type QuickRestoCookingInvoiceWithItems = QuickRestoWarehouseInvoice & {
  invoiceItems: QuickRestoWarehouseItem[];
  components: QuickRestoCookingComponent[];
};

/** Следующий номер акта приготовления («ПР799»). Не резервирует. */
export function preinitCookingNumberBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  authorization: string;
}): Promise<string> {
  return preinitNumberBackOffice(input, COOKING_MODULE, COOKING_INVOICE_CLASS);
}

/** Создать акт приготовления (шапка). `body` — `cookingInvoiceBody` из qr-body.ts. */
export function createCookingInvoiceBackOffice(
  input: BackOfficeAuth & { body: object },
): Promise<{ id: number; documentNumber: string }> {
  return createInvoiceBackOffice(input, COOKING_MODULE, "акта приготовления");
}

/** Добавить выход в акт приготовления. `body` — `cookingItemBody`; пауза и запрет повтора — как у списания. */
export function createCookingItemBackOffice(
  input: BackOfficeAuth & { documentId: number; body: object },
): Promise<{ id: number; storeQuantity: number | null; costPrice: number | null }> {
  return createItemBackOffice(input, COOKING_ITEMS_MODULE, COOKING_INVOICE_CLASS, "акта приготовления");
}

/** Акт приготовления целиком: шапка из `read`, выход и расход по техкарте. */
export async function readCookingInvoiceBackOffice(
  input: BackOfficeAuth & { documentId: number },
): Promise<QuickRestoCookingInvoiceWithItems> {
  const [header, items, components] = await Promise.all([
    readHeaderBackOffice(input, COOKING_MODULE, COOKING_INVOICE_CLASS),
    listOwnedRowsBackOffice<QuickRestoWarehouseItem>(input, COOKING_ITEMS_MODULE, COOKING_INVOICE_CLASS),
    listCookingComponentsBackOffice(input),
  ]);
  return { ...header, invoiceItems: items, components };
}

/**
 * Расход акта приготовления одним запросом. Листать нельзя: Quick Resto считает эти строки
 * на лету (у всех `id: 0`), не смотрит на `start` и на любую «страницу» отдаёт весь расход
 * заново. Постраничное чтение шло до потолка в 100 страниц: 100 запросов на каждое чтение
 * акта и расход ×100 в карточке и проверке нехватки (проверено на проде 22.12.2026, ПР799).
 */
async function listCookingComponentsBackOffice(
  input: BackOfficeAuth & { documentId: number },
): Promise<QuickRestoCookingComponent[]> {
  const response = await callQuickRestoBackOfficeData<QuickRestoBackOfficeSelectResponse<QuickRestoCookingComponent>>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: `${COOKING_COMPONENTS_MODULE}/select`,
    query: {
      start: 0,
      count: 1000,
      ownerContextId: input.documentId,
      ownerContextClassName: COOKING_INVOICE_CLASS,
      businessDayOffsetInMs: 32_400_000,
      timeZone: input.timeZoneOffset,
    },
  });
  return backOfficeSelectRows(response).rows;
}

/** Найти свои акты приготовления по метке в `comment` (как `findDiscardsByMarkerBackOffice`; на потолке страниц бросает). */
export function findCookingByMarkerBackOffice(
  input: BackOfficeAuth & { marker: string; since: number },
): Promise<QuickRestoWarehouseInvoice[]> {
  return findByMarkerBackOffice(input, COOKING_MODULE, "акты приготовления");
}

/** Провести акт приготовления. */
export function processCookingInvoiceBackOffice(
  input: BackOfficeAuth & { documentId: number },
) {
  return runDocumentAction(COOKING_MODULE, input, "process");
}

/** Отменить проведение акта приготовления (сразу после — `UNPROCESSED`). */
export function unprocessCookingInvoiceBackOffice(
  input: BackOfficeAuth & { documentId: number },
) {
  return runDocumentAction(COOKING_MODULE, input, "unprocess");
}

/** Удалить акт приготовления. `document` — свежий back-office `read`. */
export function removeCookingInvoiceBackOffice(
  input: BackOfficeAuth & { document: QuickRestoWarehouseInvoice },
) {
  return removeInvoiceBackOffice(input, COOKING_MODULE, COOKING_ITEMS_MODULE);
}

// ---------------------------------------------------------------------------
// Акты переработки (warehouse.documents.processing). Проверены на проде 2026-12-21
// (тестовый акт АП1168): docs/quickresto-integration.md.
// ---------------------------------------------------------------------------

const PROCESSING_MODULE = "warehouse.documents.processing";
const PROCESSING_ITEMS_MODULE = "warehouse.documents.items.processing";
const PROCESSING_COMPONENTS_MODULE = "warehouse.documents.items.processing.components";
const PROCESSING_INVOICE_CLASS =
  "ru.edgex.quickresto.modules.warehouse.documents.processing.ProcessingInvoice";
const PROCESSING_COMPONENT_CLASS =
  "ru.edgex.quickresto.modules.warehouse.documents.items.processing.components.ProcessingComponent";
const PROCESSING_RESULT_CLASS =
  "ru.edgex.quickresto.modules.warehouse.documents.items.processing.ProcessingInvoiceItem";

/** Следующий номер акта переработки («АП1168»). Не резервирует. */
export function preinitProcessingNumberBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  authorization: string;
}): Promise<string> {
  return preinitNumberBackOffice(input, PROCESSING_MODULE, PROCESSING_INVOICE_CLASS);
}

/** Создать акт переработки (шапка). `body` — `processingInvoiceBody` из qr-body.ts. */
export function createProcessingInvoiceBackOffice(
  input: BackOfficeAuth & { body: object },
): Promise<{ id: number; documentNumber: string }> {
  return createInvoiceBackOffice(input, PROCESSING_MODULE, "акта переработки");
}

/**
 * Добавить строку: и то, что ушло, и результат пишутся в модуль компонентов, различает их
 * `className` тела (`processingItemBody`).
 */
export function createProcessingItemBackOffice(
  input: BackOfficeAuth & { documentId: number; body: object },
): Promise<{ id: number; storeQuantity: number | null; costPrice: number | null }> {
  return createItemBackOffice(input, PROCESSING_COMPONENTS_MODULE, PROCESSING_INVOICE_CLASS, "акта переработки");
}

/** Акт переработки целиком: шапка из `read`, строки — сначала ушедшее, потом результат. */
export async function readProcessingInvoiceBackOffice(
  input: BackOfficeAuth & { documentId: number },
): Promise<QuickRestoWarehouseInvoiceWithItems> {
  const [header, components, results] = await Promise.all([
    readHeaderBackOffice(input, PROCESSING_MODULE, PROCESSING_INVOICE_CLASS),
    listOwnedRowsBackOffice<QuickRestoWarehouseItem>(input, PROCESSING_COMPONENTS_MODULE, PROCESSING_INVOICE_CLASS),
    listOwnedRowsBackOffice<QuickRestoWarehouseItem>(input, PROCESSING_ITEMS_MODULE, PROCESSING_INVOICE_CLASS),
  ]);
  // Роль строки — по списку, из которого она пришла: `className` ставим сами, а не верим ответу.
  const as = (rows: QuickRestoWarehouseItem[], className: string) => rows.map((row) => ({ ...row, className }));
  return {
    ...header,
    invoiceItems: [...as(components, PROCESSING_COMPONENT_CLASS), ...as(results, PROCESSING_RESULT_CLASS)],
  };
}

/** Найти свои акты переработки по метке в `comment` (на потолке страниц бросает). */
export function findProcessingByMarkerBackOffice(
  input: BackOfficeAuth & { marker: string; since: number },
): Promise<QuickRestoWarehouseInvoice[]> {
  return findByMarkerBackOffice(input, PROCESSING_MODULE, "акты переработки");
}

/** Провести акт переработки: остатки обоих складов двигаются сразу. */
export function processProcessingInvoiceBackOffice(input: BackOfficeAuth & { documentId: number }) {
  return runDocumentAction(PROCESSING_MODULE, input, "process");
}

/** Отменить проведение акта переработки (сразу после — `UNPROCESSED`). */
export function unprocessProcessingInvoiceBackOffice(input: BackOfficeAuth & { documentId: number }) {
  return runDocumentAction(PROCESSING_MODULE, input, "unprocess");
}

/** Удалить акт переработки. `document` — свежий back-office `read`. */
export function removeProcessingInvoiceBackOffice(
  input: BackOfficeAuth & { document: QuickRestoWarehouseInvoice },
) {
  return removeInvoiceBackOffice(input, PROCESSING_MODULE, PROCESSING_ITEMS_MODULE);
}

// Приходная накладная: контракт — docs/quickresto-integration.md, «Операции над приходной накладной».
const INCOMING_MODULE = MARKED_INVOICES.supply.moduleName;
const PAYMENT_ACCOUNT_CLASS = "ru.edgex.quickresto.modules.finances.tranaccounts.TranAccount";
const INCOMING_ITEMS_MODULE = "warehouse.documents.items.incoming";
const INCOMING_INVOICE_CLASS = MARKED_INVOICES.supply.className;

/** Следующий номер накладной («ПН…») — только когда в бумаге номера нет. */
export function preinitIncomingNumberBackOffice(input: {
  layerName: string;
  baseUrl?: string | null;
  authorization: string;
}): Promise<string> {
  return preinitNumberBackOffice(input, INCOMING_MODULE, INCOMING_INVOICE_CLASS);
}

/** Создать накладную (шапка). `body` — `supplyHeaderBody`. */
export function createIncomingInvoiceBackOffice(
  input: BackOfficeAuth & { body: object },
): Promise<{ id: number; documentNumber: string }> {
  return createInvoiceBackOffice(input, INCOMING_MODULE, "накладной");
}

/** Добавить строку. `body` — `supplyItemBody`; суммы в ответе — нули, сверять повторным чтением. */
export function createIncomingItemBackOffice(input: BackOfficeAuth & { documentId: number; body: object }) {
  return createItemBackOffice(input, INCOMING_ITEMS_MODULE, INCOMING_INVOICE_CLASS, "накладной");
}

/** Накладная целиком: шапка с итогами и отметкой оплаты и строки с суммами. */
export async function readIncomingInvoiceBackOffice(
  input: BackOfficeAuth & { documentId: number },
): Promise<QuickRestoWarehouseInvoiceWithItems> {
  const [header, invoiceItems] = await Promise.all([
    readHeaderBackOffice(input, INCOMING_MODULE, INCOMING_INVOICE_CLASS),
    listOwnedRowsBackOffice<QuickRestoWarehouseItem>(input, INCOMING_ITEMS_MODULE, INCOMING_INVOICE_CLASS),
  ]);
  return { ...header, invoiceItems };
}

/** Свои накладные по метке — как `findDiscardsByMarkerBackOffice`. */
export function findIncomingByMarkerBackOffice(input: BackOfficeAuth & { marker: string; since: number }) {
  return findByMarkerBackOffice(input, INCOMING_MODULE, "накладные");
}

/** Провести накладную. */
export function processIncomingInvoiceBackOffice(input: BackOfficeAuth & { documentId: number }) {
  return runDocumentAction(INCOMING_MODULE, input, "process");
}

/** Отменить проведение накладной. */
export function unprocessIncomingInvoiceBackOffice(input: BackOfficeAuth & { documentId: number }) {
  return runDocumentAction(INCOMING_MODULE, input, "unprocess");
}

/** Отметить накладную оплаченной (счёт и момент) или снять отметку. `document` — свежий `read`. */
export async function updateIncomingPaymentBackOffice(
  input: BackOfficeAuth & {
    document: QuickRestoWarehouseInvoice;
    payment: { paidAt: number; accountId: number } | null;
  },
): Promise<void> {
  const original = cloneJson(input.document) as Record<string, unknown>;
  delete original.invoiceItems;
  await callQuickRestoBackOfficeData<unknown>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: `${INCOMING_MODULE}/update`,
    query: discardWriteQuery(input.timeZoneOffset),
    body: {
      ...original,
      paid: input.payment !== null,
      paymentDate: input.payment?.paidAt ?? null,
      transactionAccount: input.payment && { id: input.payment.accountId, className: PAYMENT_ACCOUNT_CLASS },
      original_entity_sent: cloneJson(original),
    },
  });
}

/** Удалить непроведённую накладную (удаление мягкое). */
export function removeIncomingInvoiceBackOffice(input: BackOfficeAuth & { document: QuickRestoWarehouseInvoice }) {
  return removeInvoiceBackOffice(input, INCOMING_MODULE, INCOMING_ITEMS_MODULE);
}

const STORE_PRODUCTS_MODULE = "warehouse.store.products";

/**
 * Остатки склада одним запросом: id товара Quick Resto → остаток в единице товара. Позиции,
 * которых на складе никогда не было, в ответ не попадают. Листать нельзя: раздел не смотрит на
 * `start` и на любую «страницу» отдаёт весь список (проверено на проде 21.12.2026).
 */
export async function listStoreStockBackOffice(
  input: BackOfficeAuth & { storeExternalId: number },
): Promise<Map<number, number>> {
  const response = await callQuickRestoBackOfficeData<QuickRestoBackOfficeSelectResponse<Record<string, unknown>>>({
    layerName: input.layerName,
    baseUrl: input.baseUrl,
    authorization: input.authorization,
    path: `${STORE_PRODUCTS_MODULE}/select`,
    query: {
      start: 0,
      count: 5000,
      ownerContextId: input.storeExternalId,
      ownerContextClassName: STORE_CLASS,
      businessDayOffsetInMs: 32_400_000,
      timeZone: input.timeZoneOffset,
    },
  });
  const stock = new Map<number, number>();
  for (const row of backOfficeSelectRows(response).rows)
    if (typeof row.productId === "number" && typeof row.productQuantityMU === "number")
      stock.set(row.productId, row.productQuantityMU);
  return stock;
}

/**
 * Строки техкарты полуфабриката или блюда (`routecard/select`, без обёртки `{object}`) как
 * есть. Без техкарты — пустой список. Разбор для расчёта расхода — `parseRouteCardRows`
 * (`stock/acts/cooking.ts`; `pack` — из `storeProductVersion`, `ratio` не используется):
 * проверке «техкарта не пуста» перед проведением разбор не нужен, и строка, которую он не
 * понял, не должна мешать провести акт — расход посчитает Quick Resto.
 */
export async function listRouteCardBackOffice(
  input: BackOfficeAuth & { productClassName: string; productId: number },
): Promise<unknown[]> {
  const pageSize = 150;
  const { rows, stopped } = await scanPages<Record<string, unknown>>(
    async (start) => {
      const response = await callQuickRestoBackOfficeData<
        QuickRestoBackOfficeSelectResponse<Record<string, unknown>>
      >({
        layerName: input.layerName,
        baseUrl: input.baseUrl,
        authorization: input.authorization,
        path: `${ROUTECARD_MODULE}/select`,
        query: {
          start,
          count: pageSize,
          ownerContextId: input.productId,
          ownerContextClassName: input.productClassName,
          businessDayOffsetInMs: 32_400_000,
          timeZone: input.timeZoneOffset,
        },
      });
      return backOfficeSelectRows(response).rows;
    },
    { pageSize, maxPages: 20 },
  );
  if (stopped === "cap") {
    throw new Error("Не удалось прочитать техкарту Quick Resto до конца — попробуйте ещё раз");
  }
  return rows;
}

/** Поставщики: публичный список по одному классу отдаёт все три (организация, ИП, физлицо). */
export async function listProviders(input: { layerName: string; login: string; password: string }) {
  return callQuickResto<Array<Record<string, unknown>>>({
    ...input,
    path: "list",
    moduleName: "warehouse.providers",
    className: "ru.edgex.quickresto.modules.warehouse.providers.Organization",
  });
}

/** Ставки НДС: `value` — процент, «Без НДС» — это 0. */
export async function listVatRates(input: { layerName: string; login: string; password: string }) {
  return callQuickResto<Array<Record<string, unknown>>>({
    ...input,
    path: "list",
    moduleName: "core.dictionaries.vat",
    className: "ru.edgex.quickresto.modules.core.dictionaries.vat.Vat",
  });
}

/** Счета оплаты: название — в `name`. */
export async function listPaymentAccounts(input: { layerName: string; login: string; password: string }) {
  return callQuickResto<Array<Record<string, unknown>>>({
    ...input,
    path: "list",
    moduleName: "finances.tranaccounts",
    className: PAYMENT_ACCOUNT_CLASS,
  });
}

/**
 * Справочник причин списания (public API). `raw` — объект причины целиком: его
 * хранит `stock_discard_reasons.raw` и отправляет в акт как есть.
 */
export async function listDiscardReasons(input: {
  layerName: string;
  login: string;
  password: string;
}): Promise<Array<{ id: number; description: string; withdrawFromStore: boolean; deleted: boolean; raw: unknown }>> {
  const rows = await callQuickResto<Array<Record<string, unknown>>>({
    ...input,
    path: "list",
    moduleName: DISCARD_REASON_MODULE,
    className: DISCARD_REASON_CLASS,
  });
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => typeof row.id === "number" && typeof row.description === "string")
    .map((row) => ({
      id: row.id as number,
      description: row.description as string,
      withdrawFromStore: row.withdrawFromStore === true,
      deleted: row.deleted === true,
      raw: row,
    }));
}
