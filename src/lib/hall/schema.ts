import { z } from "zod";

export type ReservationAction =
  | "create" | "walk_in" | "update" | "details" | "deposit" | "seat" | "move"
  | "extend" | "finish" | "cancel" | "no_show" | "revert" | "terms";

const uuid = z.string().uuid("Проверьте выбранный стол или гостя");
/** Столов — сколько угодно (мероприятие на весь зал); верх — живые столы заведения, проверяет база. */
const tableIds = z.array(uuid).min(1, "Выберите стол");
const channel = z.enum(["call", "telegram", "whatsapp", "instagram"], { message: "Укажите, откуда резерв" });
/** До 500 — верх мероприятия; одному столу база разрешает до 60 (`MAX_PARTY_SINGLE`, event.ts). */
const partySize = z.number({ message: "Проверьте число гостей" }).int().min(1, "Проверьте число гостей").max(500, "Проверьте число гостей");
const durationMin = z.number({ message: "Проверьте продолжительность резерва" }).int()
  .min(30, "Проверьте продолжительность резерва").max(900, "Проверьте продолжительность резерва");
const wishes = z.string().max(2000, "Пожелания слишком длинные").nullable();
const reason = z.string().max(500, "Причина слишком длинная").nullable();
const money = z.number({ message: "Проверьте сумму" }).min(0, "Проверьте сумму").max(100000000, "Проверьте сумму")
  .refine((n) => Math.round(n * 100) / 100 === n, "Проверьте сумму");
const wants = z.object({
  console: z.enum(["ps4", "ps5"]).nullable().optional(),
  vip: z.boolean().optional(),
}).strict();

/** Гость брони: существующий или минимальная карточка (имя + контакт). */
const guestRef = z.union([
  z.object({ id: uuid }).strict(),
  z.object({
    name: z.string().max(200).nullable().optional(),
    contactKind: z.string().max(40).nullable().optional(),
    contact: z.string().max(200).nullable().optional(),
  }).strict(),
]);
/** Кто сидит вместе с главным гостем: список целиком (`crm_reservation_companions_set`). */
export const companionsSchema = z.array(guestRef).max(19, "Проверьте список гостей");
const startsAt = z.string({ message: "Проверьте время резерва" }).min(1, "Проверьте время резерва");
/** Рабочая дата, которую видел клиент: база откажет, если время в неё не попадает. */
const businessDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Проверьте дату резерва");

export const reservationInputSchema: Record<ReservationAction, z.ZodTypeAny> = {
  create: z.object({
    startsAt, businessDate: businessDate.optional(), durationMin, partySize, tableIds, channel, guest: guestRef,
    wants: wants.nullable().optional(), wishes: wishes.optional(),
  }).strict(),
  walk_in: z.object({
    partySize, tableIds, guest: guestRef.nullable().optional(),
  }).strict(),
  update: z.object({
    startsAt: startsAt.optional(), businessDate: businessDate.optional(), durationMin: durationMin.optional(), partySize: partySize.optional(),
    tableIds: tableIds.optional(), guest: guestRef.nullable().optional(), channel: z.enum(["call", "telegram", "whatsapp", "instagram", "walk_in"]).optional(),
    wishes: wishes.optional(), confirmed: z.boolean().optional(), wants: wants.nullable().optional(),
  }).strict(),
  details: z.object({
    cars: z.array(z.string().trim().min(1, "Проверьте номера автомобилей").max(20, "Проверьте номера автомобилей")).max(20, "Проверьте номера автомобилей").optional(),
    // «Что приготовить» обязательно в форме (`hookahMixError`), но сервер и база принимают и
    // пустое: вкладка прошлой сборки во время выкатки шлёт «на выбор мастера» (mix: null).
    hookah: z.object({ prepare: z.boolean(), mix: z.string().max(200, "Проверьте кальян к приходу").nullable().optional() }).strict().nullable().optional(),
    rulesAck: z.boolean().optional(),
    wishes: wishes.optional(),
    channel: z.enum(["call", "telegram", "whatsapp", "instagram", "walk_in"]).optional(),
    phone: z.string().max(40, "Проверьте номер телефона гостя").nullable().optional(),
    /** Записать новые номера автомобилей и в карточку гостя (переключатель в форме). */
    carsToGuest: z.boolean().optional(),
  }).strict(),
  deposit: z.object({
    final: z.number({ message: "Проверьте сумму депозита" }).min(0, "Проверьте сумму депозита"),
    reason: reason.optional(),
  }).strict(),
  /** `late` — выбор хостес при опоздании больше 15 минут: true — опоздали, false — пришли вовремя. */
  seat: z.object({ late: z.boolean().optional() }).strict(),
  move: z.object({ tableIds }).strict(),
  extend: z.object({ durationMin }).strict(),
  /** `finishedAt` — время ухода, только для стола прошедшего рабочего дня (закрыть задним числом). */
  finish: z.object({ finishedAt: z.string().min(1, "Проверьте время ухода").max(40, "Проверьте время ухода").optional() }).strict(),
  cancel: z.object({ reason: reason.optional() }).strict(),
  no_show: z.object({ reason: reason.optional() }).strict(),
  revert: z.object({}).strict(),
  /** «Условия» мероприятия: переданные поля заменяют записанные, null очищает. */
  terms: z.object({
    deposit: money.nullable().optional(),
    prepayment: money.nullable().optional(),
    note: z.string().max(500, "Комментарий слишком длинный").nullable().optional(),
  }).strict(),
};

export type ReservationCommandInput = { id?: string; revision?: number; request: string; input: unknown };

export const venueTableSchema = z.object({
  id: z.string().uuid().optional(),
  hallId: z.string().uuid("Выберите зал"),
  code: z.string().trim().min(1, "Укажите номер стола").max(8, "Номер стола слишком длинный"),
  name: z.string().trim().min(1, "Укажите название стола").max(60, "Название слишком длинное"),
  comfortGuests: z.number({ message: "Проверьте число гостей" }).int().min(1, "Проверьте число гостей").max(60, "Проверьте число гостей"),
  maxGuests: z.number({ message: "Проверьте число гостей" }).int().min(1, "Проверьте число гостей").max(60, "Проверьте число гостей"),
  seatingNote: z.string().trim().max(300, "Подсказка длиннее 300 знаков").transform((s) => s || null).nullable(),
  description: z.string().trim().max(2000, "Описание длиннее 2000 знаков").transform((s) => s || null).nullable(),
  /** id стола в схеме Quick Resto; null — не связан. */
  quickrestoTableId: z.number().int().positive("Проверьте стол Quick Resto").nullable(),
  console: z.enum(["ps4", "ps5"]).nullable(),
  isVip: z.boolean(),
  vipHourPrice: z.number({ message: "Проверьте цену часа" }).min(0, "Проверьте цену часа").max(1_000_000, "Проверьте цену часа").nullable(),
}).refine((v) => v.comfortGuests <= v.maxGuests, { message: "Комфортно — не больше максимума", path: ["comfortGuests"] });
export type VenueTableInput = z.input<typeof venueTableSchema>;

/** Текст ошибки повторного номера стола: сервер бросает его, форма привязывает к полю «Номер». */
export const DUPLICATE_TABLE_CODE_MESSAGE = "Стол с таким номером уже есть";
/** Стол Quick Resto уже связан с другим столом заведения. */
export const DUPLICATE_QUICKRESTO_TABLE_MESSAGE = "Этот стол Quick Resto уже связан с другим столом";
