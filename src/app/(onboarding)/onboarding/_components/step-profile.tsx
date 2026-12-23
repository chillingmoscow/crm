"use client";

import { useState, useRef, useMemo } from "react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Loader2, Upload, UserRound, HelpCircle } from "lucide-react";
import { toast } from "sonner";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ConnectTelegramButton } from "@/components/telegram/connect-button";
import { uploadAvatar, saveProfile } from "../actions";

// ─── Schema ──────────────────────────────────────────────────────────────────

const schema = z.object({
  firstName:  z.string().min(1, "Введите имя"),
  lastName:   z.string().min(1, "Введите фамилию"),
  gender:     z.enum(["male", "female"], { required_error: "Выберите пол" }),
  birthDay:   z.string().min(1, "Укажите день"),
  birthMonth: z.string().min(1, "Укажите месяц"),
  birthYear:  z.string().min(1, "Укажите год"),
  phone:      z.string().min(1, "Укажите телефон"),
  telegramId: z.string().min(1, "Укажите Telegram ID").regex(/^\d+$/, "Telegram ID — только цифры"),
  address:    z.string().optional(),
});

// Вход через Telegram настроен: ID пишет сервер по кнопке, поля нет. Подключение
// не обязательно — если у Telegram сбой, человек всё равно закончит анкету.
const telegramLoginSchema = schema.extend({ telegramId: z.string() });

type Form = z.infer<typeof schema>;

// ─── Props ────────────────────────────────────────────────────────────────────

export interface ProfileInitialData {
  firstName:  string;
  lastName:   string;
  photoUrl:   string | null;
  gender:     string | null;
  birthDate:  string | null;
  phone:      string | null;
  telegramId: string | null;
  address:    string | null;
}

interface Props {
  initial:   ProfileInitialData;
  stepLabel: string;
  /** Вход через Telegram настроен: вместо ввода ID — кнопка. */
  telegramClientId: string | null;
  onNext:    () => void;
  onSaved?:  (data: ProfileInitialData) => void;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const GENDERS = [
  { value: "male",   label: "Мужской" },
  { value: "female", label: "Женский" },
] as const;

const MONTHS = [
  "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
  "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь",
];

function daysInMonth(month: string, year: string): number {
  const m = parseInt(month, 10);
  const y = parseInt(year, 10);
  if (!m || !y) return 31;
  return new Date(y, m, 0).getDate();
}

// ─── Component ────────────────────────────────────────────────────────────────

export function StepProfile({ initial, stepLabel, telegramClientId, onNext, onSaved }: Props) {
  const [photoPreview, setPhotoPreview] = useState<string | null>(initial.photoUrl);
  const [uploading, setUploading]       = useState(false);
  const [photoUrl, setPhotoUrl]         = useState<string | null>(initial.photoUrl);
  const fileRef         = useRef<HTMLInputElement>(null);
  const tooltipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [tooltipVisible, setTooltipVisible] = useState(false);

  const showTooltip = () => {
    if (tooltipTimerRef.current) clearTimeout(tooltipTimerRef.current);
    setTooltipVisible(true);
    tooltipTimerRef.current = setTimeout(() => setTooltipVisible(false), 5000);
  };
  const hideTooltip = () => {
    if (tooltipTimerRef.current) clearTimeout(tooltipTimerRef.current);
    tooltipTimerRef.current = setTimeout(() => setTooltipVisible(false), 5000);
  };

  // Parse initial birth date if present
  const [initYear, initMonth, initDay] = initial.birthDate?.split("-") ?? ["", "", ""];

  const currentYear = new Date().getFullYear();
  const minYear = currentYear - 100;
  const maxYear = currentYear - 14;

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    control,
    formState: { errors, isSubmitting },
  } = useForm<Form>({
    resolver: zodResolver(telegramClientId ? telegramLoginSchema : schema),
    defaultValues: {
      firstName:  initial.firstName,
      lastName:   initial.lastName,
      gender:     (initial.gender === "male" || initial.gender === "female")
                    ? initial.gender
                    : undefined,
      birthDay:   initDay  ?? "",
      birthMonth: initMonth ?? "",
      birthYear:  initYear  ?? "",
      phone:      initial.phone ?? "",
      telegramId: initial.telegramId ?? "",
      address:    initial.address ?? "",
    },
  });

  const selectedGender = watch("gender");
  const watchMonth     = watch("birthMonth");
  const watchYear      = watch("birthYear");

  const maxDay = useMemo(
    () => daysInMonth(watchMonth, watchYear),
    [watchMonth, watchYear],
  );

  const dayOptions = Array.from({ length: maxDay }, (_, i) =>
    String(i + 1).padStart(2, "0"),
  );

  const yearOptions = Array.from(
    { length: maxYear - minYear + 1 },
    (_, i) => String(maxYear - i),
  );

  // ── Photo upload ────────────────────────────────────────────────────────────
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setPhotoPreview(URL.createObjectURL(file));
    setUploading(true);

    const fd = new FormData();
    fd.append("file", file);
    const { url, error } = await uploadAvatar(fd);

    setUploading(false);
    if (error) {
      toast.error(error);
      setPhotoPreview(initial.photoUrl);
      return;
    }
    setPhotoUrl(url);
  };

  // ── Submit ──────────────────────────────────────────────────────────────────
  const onSubmit = async (values: Form) => {
    const birthDate = values.birthYear && values.birthMonth && values.birthDay
      ? `${values.birthYear}-${values.birthMonth.padStart(2, "0")}-${values.birthDay.padStart(2, "0")}`
      : "";

    const { error, telegramNote } = await saveProfile({
      firstName:  values.firstName,
      lastName:   values.lastName,
      gender:     values.gender,
      birthDate,
      phone:      values.phone,
      telegramId: telegramClientId ? null : values.telegramId,
      address:    values.address ?? "",
      photoUrl,
    });

    if (error) {
      toast.error(error);
      return;
    }
    if (telegramNote) toast.warning(telegramNote, { duration: 15000 });

    onSaved?.({
      firstName:  values.firstName,
      lastName:   values.lastName,
      photoUrl,
      gender:     values.gender,
      birthDate:  birthDate || null,
      phone:      values.phone,
      telegramId: telegramNote ? initial.telegramId : values.telegramId || null,
      address:    values.address ?? null,
    });
    onNext();
  };

  return (
    <div className="bg-card rounded-2xl border border-border shadow-sm">

      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div className="px-8 pt-8 pb-6 border-b border-border">
        <div className="flex items-center justify-between mb-5">
          <div className="w-12 h-12 rounded-2xl bg-brand/10 flex items-center justify-center">
            <UserRound className="w-6 h-6 text-brand" />
          </div>
          <span className="text-xs font-medium text-muted-foreground bg-muted/50 px-3 py-1 rounded-full">
            {stepLabel}
          </span>
        </div>
        <h1 className="text-2xl font-semibold text-foreground mb-1">Ваш профиль</h1>
        <p className="text-sm text-muted-foreground">Расскажите немного о себе</p>
      </div>

      {/* ── Body ───────────────────────────────────────────────────────────── */}
      <form onSubmit={handleSubmit(onSubmit)}>
        <div className="px-8 py-6 space-y-6">

          {/* ── Фото ─────────────────────────────────────────────────────── */}
          <div className="flex items-center gap-5">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="relative w-20 h-20 rounded-full border-2 border-dashed border-border
                         hover:border-brand/60 transition-colors duration-150 overflow-hidden
                         flex items-center justify-center bg-muted/50 shrink-0"
            >
              {photoPreview ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={photoPreview} alt="Фото" className="w-full h-full object-cover" />
              ) : (
                <Upload className="w-5 h-5 text-muted-foreground" />
              )}
              {uploading && (
                <div className="absolute inset-0 bg-card/80 flex items-center justify-center">
                  <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
                </div>
              )}
            </button>
            <div>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={uploading}
                className="h-9 px-4 rounded-xl border border-border bg-card hover:bg-muted/50
                           text-foreground text-sm font-medium transition-colors duration-150
                           disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {photoPreview ? "Заменить фото" : "Загрузить фото"}
              </button>
              <p className="text-xs text-muted-foreground mt-1.5">PNG, JPG до 5 МБ</p>
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={handleFileChange}
            />
          </div>

          {/* ── Личные данные ─────────────────────────────────────────────── */}
          <div className="space-y-4">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              Личные данные
            </p>

            {/* Имя + Фамилия */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label htmlFor="firstName" className="text-sm font-medium text-foreground">Имя</label>
                <input
                  id="firstName"
                  placeholder="Иван"
                  className={inputCls(!!errors.firstName)}
                  {...register("firstName")}
                />
                {errors.firstName && (
                  <p className="text-xs text-destructive">{errors.firstName.message}</p>
                )}
              </div>
              <div className="space-y-1.5">
                <label htmlFor="lastName" className="text-sm font-medium text-foreground">Фамилия</label>
                <input
                  id="lastName"
                  placeholder="Иванов"
                  className={inputCls(!!errors.lastName)}
                  {...register("lastName")}
                />
                {errors.lastName && (
                  <p className="text-xs text-destructive">{errors.lastName.message}</p>
                )}
              </div>
            </div>

            {/* Пол — только 2 варианта */}
            <div className="space-y-1.5">
              <label className="text-sm font-medium text-foreground">Пол</label>
              <div className="flex gap-2">
                {GENDERS.map(({ value, label }) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setValue("gender", value, { shouldValidate: true })}
                    className={[
                      "flex-1 h-11 rounded-xl border text-sm transition-colors duration-150 font-medium",
                      selectedGender === value
                        ? "bg-brand/10 border-brand text-brand"
                        : "border-border text-muted-foreground hover:border-foreground/20 hover:bg-muted/50",
                    ].join(" ")}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {errors.gender && (
                <p className="text-xs text-destructive">{errors.gender.message}</p>
              )}
            </div>

            {/* Дата рождения — 3 селекта */}
            <div className="space-y-1.5">
              <label className="text-sm font-medium text-foreground">Дата рождения</label>
              <div className="grid grid-cols-3 gap-2">
                {/* День */}
                <Controller
                  name="birthDay"
                  control={control}
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger className={selectTriggerCls(!!errors.birthDay)}>
                        <SelectValue placeholder="День" />
                      </SelectTrigger>
                      <SelectContent className="max-h-60 rounded-xl border-border shadow-lg">
                        {dayOptions.map((d) => (
                          <SelectItem key={d} value={d}>{parseInt(d, 10)}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
                {/* Месяц */}
                <Controller
                  name="birthMonth"
                  control={control}
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger className={selectTriggerCls(!!errors.birthMonth)}>
                        <SelectValue placeholder="Месяц" />
                      </SelectTrigger>
                      <SelectContent className="max-h-60 rounded-xl border-border shadow-lg">
                        {MONTHS.map((m, i) => (
                          <SelectItem key={i} value={String(i + 1).padStart(2, "0")}>{m}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
                {/* Год */}
                <Controller
                  name="birthYear"
                  control={control}
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger className={selectTriggerCls(!!errors.birthYear)}>
                        <SelectValue placeholder="Год" />
                      </SelectTrigger>
                      <SelectContent className="max-h-60 rounded-xl border-border shadow-lg">
                        {yearOptions.map((y) => (
                          <SelectItem key={y} value={y}>{y}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </div>
              {(errors.birthDay || errors.birthMonth || errors.birthYear) && (
                <p className="text-xs text-destructive">Укажите дату рождения</p>
              )}
            </div>
          </div>

          {/* ── Контакты ──────────────────────────────────────────────────── */}
          <div className="space-y-4">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              Контакты
            </p>

            {/* Телефон */}
            <div className="space-y-1.5">
              <label htmlFor="phone" className="text-sm font-medium text-foreground">Телефон</label>
              <input
                id="phone"
                type="tel"
                placeholder="+7 (999) 000-00-00"
                className={inputCls(!!errors.phone)}
                {...register("phone")}
              />
              {errors.phone && (
                <p className="text-xs text-destructive">{errors.phone.message}</p>
              )}
            </div>

            {/* Telegram: кнопка, а где вход не настроен — числовой ID */}
            {telegramClientId ? (
              <div className="space-y-1.5">
                <p className="text-sm font-medium text-foreground">Telegram</p>
                <ConnectTelegramButton
                  clientId={telegramClientId}
                  connected={Boolean(initial.telegramId)}
                  onConnected={(id) => setValue("telegramId", id)}
                />
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5">
                  <label htmlFor="telegramId" className="text-sm font-medium text-foreground">
                    Telegram ID
                  </label>
                  <div
                    className="relative inline-flex"
                    onMouseEnter={showTooltip}
                    onMouseLeave={hideTooltip}
                  >
                    {/* Кнопка, а не голый значок: на телефоне наведения нет, подсказка
                        открывается нажатием (и, как с мышью, сама прячется через 5 секунд). */}
                    <button
                      type="button"
                      aria-label="Как узнать Telegram ID"
                      aria-expanded={tooltipVisible}
                      onClick={showTooltip}
                      className="touch-target inline-flex rounded-full text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <HelpCircle className="w-4 h-4" />
                    </button>
                    {tooltipVisible && (
                      <div
                        onMouseEnter={showTooltip}
                        onMouseLeave={hideTooltip}
                        className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2
                                   w-64 rounded-xl bg-foreground px-3 py-2.5 text-xs text-background shadow-lg z-10"
                      >
                        Чтобы узнать свой числовой ID, напишите боту{" "}
                        <a
                          href="https://t.me/userinfobot"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-semibold text-background underline hover:opacity-80"
                        >
                          @userinfobot
                        </a>{" "}
                        в Telegram — он пришлёт ваш ID в ответ.
                        <div className="absolute top-full left-1/2 -translate-x-1/2 -mt-px
                                        border-4 border-transparent border-t-foreground" />
                      </div>
                    )}
                  </div>
                </div>
                <input
                  id="telegramId"
                  inputMode="numeric"
                  placeholder="123456789"
                  className={inputCls(!!errors.telegramId)}
                  {...register("telegramId")}
                />
                {errors.telegramId && (
                  <p className="text-xs text-destructive">{errors.telegramId.message}</p>
                )}
              </div>
            )}

            {/* Адрес */}
            <div className="space-y-1.5">
              <label htmlFor="address" className="text-sm font-medium text-foreground">
                Адрес проживания
                <span className="ml-1.5 text-xs font-normal text-muted-foreground">(необязательно)</span>
              </label>
              <input
                id="address"
                placeholder="г. Москва, ул. Пушкина, д. 1, кв. 1"
                className={inputCls(false)}
                {...register("address")}
              />
            </div>
          </div>
        </div>

        {/* ── Footer ─────────────────────────────────────────────────────── */}
        <div className="px-8 pb-8">
          <button
            type="submit"
            disabled={isSubmitting || uploading}
            className="h-12 w-full rounded-xl bg-brand hover:bg-brand-hover text-brand-foreground text-sm
                       font-medium transition-colors duration-150 flex items-center justify-center
                       disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
            Далее
          </button>
        </div>
      </form>
    </div>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function inputCls(hasError: boolean) {
  return [
    "h-12 w-full rounded-xl border px-4 text-base sm:text-sm bg-card placeholder:text-muted-foreground",
    "outline-none transition-colors duration-150",
    hasError
      ? "border-destructive/50 focus:border-destructive focus:ring-2 focus:ring-destructive/20"
      : "border-border hover:border-foreground/20 focus:border-brand focus:ring-2 focus:ring-brand/20",
  ].join(" ");
}

function selectTriggerCls(hasError: boolean) {
  return [
    "h-12 rounded-xl text-sm bg-card transition-colors duration-150",
    hasError
      ? "border-destructive/50 focus:border-destructive focus:ring-2 focus:ring-destructive/20"
      : "border-border hover:border-foreground/20 focus:border-brand focus:ring-2 focus:ring-brand/20",
  ].join(" ");
}
