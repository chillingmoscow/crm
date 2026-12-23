/* eslint-disable @next/next/no-img-element */
"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Controller, useForm, useWatch, type FieldErrors } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { celebrate as fireConfetti } from "@/lib/celebrate";
import {
  Camera,
  FileText,
  Loader2,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConnectTelegramButton } from "@/components/telegram/connect-button";
import { useConfirm } from "@/components/shared/confirm-dialog";
import { SaveBar } from "@/components/shared/save-bar";
import { StatusBadge } from "@/components/ui/status-badge";
import { errorText } from "@/lib/actions/error-text";
import { formatDateCell } from "@/lib/format/date";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { ProfilePageFrame } from "@/components/shared/page-frame";
import { TablePageHeader } from "@/components/shared/table/table-page-header";
import { Input } from "@/components/ui/input";
import { PhoneInput } from "@/components/ui/phone-input";
import { isPhoneComplete, PHONE_INCOMPLETE } from "@/lib/format/phone";
import { DatePicker } from "@/components/ui/date-picker";
import { Label } from "@/components/ui/label";
import { Field } from "@/components/ui/field";
import { OptionSelect } from "@/components/ui/option-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { createClient } from "@/lib/supabase/client";
import { translateError } from "@/lib/i18n/translate-error";
import {
  GENDER_OPTIONS,
  genderFormField,
  genderFormValue,
  type Gender,
} from "@/lib/people/gender";
import { updateOwnProfile, type OwnProfile } from "../actions";
import { requestEmailChange } from "../email-change-actions";
import { personInitials } from "@/lib/format/initials";
import { avatarImageUrl } from "@/lib/people/avatar-thumb";

const schema = z.object({
  first_name:  z.string().min(1, "Обязательное поле"),
  last_name:   z.string().min(1, "Обязательное поле"),
  phone:       z.string().optional(),
  telegram_id: z.string().optional(),
  gender:      genderFormField,
  birth_date:  z.string().optional(),
  address:     z.string().optional(),
});

type FormValues = z.infer<typeof schema>;

/** Обязательные поля в порядке на странице. */
const REQUIRED_FIELDS = ["first_name", "last_name", "gender"] as const;

/** Показать поле: «Сохранить» внизу экрана, а поле может быть выше и не видно. */
function showField(id: string) {
  const control = document.getElementById(id);
  control?.focus({ preventScroll: true });
  control?.scrollIntoView({ block: "center" });
}

function formValues(profile: OwnProfile): FormValues {
  return {
    first_name:  profile.first_name ?? "",
    last_name:   profile.last_name ?? "",
    phone:       profile.phone ?? "",
    telegram_id: profile.telegram_id ?? "",
    gender:      genderFormValue(profile.gender),
    birth_date:  profile.birth_date ?? "",
    address:     profile.address ?? "",
  };
}

interface Props {
  profile:        OwnProfile;
  email:          string;
  emailConfirmed: boolean;
  /** Вход через Telegram настроен: вместо ввода ID — кнопка. */
  telegramClientId: string | null;
}

function FormSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-[14px] border bg-card p-5 flex flex-col gap-4">
      <header className="flex flex-col gap-0.5">
        <h2 className="text-base font-semibold text-foreground leading-tight">
          {title}
        </h2>
        {description && (
          <p className="text-[13px] text-muted-foreground leading-snug">
            {description}
          </p>
        )}
      </header>
      {children}
    </section>
  );
}

// Поля, которые считаем для метрики заполненности профиля + friendly
// микро-онбординг под прогресс-баром («следующие шаги»). Текст
// формулируется приветливо — мы НЕ говорим юзеру «ты обязан», мы
// объясняем зачем это нам и ему.
const COMPLETION_FIELDS = [
  {
    key: "avatar",
    label: "Фото",
    hint: "Добавьте фото — коллеги будут узнавать вас в списке и в чатах",
  },
  {
    key: "first_name",
    label: "Имя",
    hint: "Заполните имя — это первое, что увидят коллеги",
  },
  {
    key: "last_name",
    label: "Фамилия",
    hint: "Укажите фамилию — пригодится для документов и сводок",
  },
  {
    key: "phone",
    label: "Телефон",
    hint: "Оставьте телефон — чтобы быть на связи во время смены и по срочным вопросам",
  },
  {
    key: "telegram_id",
    label: "Telegram",
    hint: (
      <>
        Добавьте Telegram ID — вас пригласят в рабочие чаты команды. Узнать
        свой ID можно через бота{" "}
        <a
          href="https://t.me/WhatChatIDBot"
          target="_blank"
          rel="noopener noreferrer"
          className="text-brand underline"
        >
          @WhatChatIDBot
        </a>
      </>
    ),
  },
  {
    key: "gender",
    label: "Пол",
    hint: "Укажите пол — используем для статистики и опросов команды",
  },
  {
    key: "birth_date",
    label: "Дата рождения",
    hint: "Поделитесь датой рождения — поздравим и приготовим подарок 🎂",
  },
  {
    key: "address",
    label: "Адрес",
    hint: "Укажите адрес — посчитаем стоимость такси после поздней смены",
  },
] as const;

const TOTAL_WEIGHT = COMPLETION_FIELDS.length;

export function ProfileSettingsPage({
  profile,
  email,
  emailConfirmed,
  telegramClientId,
}: Props) {
  const [avatarUrl, setAvatarUrl]                 = useState<string | null>(profile.avatar_url);
  const [contactEmail, setContactEmail]           = useState(email);
  const [isPending, startTransition]              = useTransition();
  const [photoModalOpen, setPhotoModalOpen]      = useState(false);
  const [photoFile, setPhotoFile]                = useState<File | null>(null);
  const [uploadingAvatar, setUploadingAvatar]    = useState(false);
  const [pendingEmailChange, setPendingEmailChange] = useState(false);
  const { confirm, dialog: confirmDialog } = useConfirm();
  // После того как юзер сохранил 100% профиль — карточка-онбординг исчезает.
  // Если он вернётся и опустошит поле — карточка вернётся с этим пустым шагом.
  // null — ещё не решали: скрыта, если профиль уже заполнен. Решение — при
  // отрисовке, а не эффектом: иначе заполненный профиль открывался с карточкой,
  // и она исчезала после загрузки скриптов, поднимая всю страницу.
  const [meterHiddenChoice, setMeterHidden] = useState<boolean | null>(null);
  // Какое значение % было перед сейв-кликом — нужно чтобы триггерить
  // confetti ТОЛЬКО при переходе с <100% на 100%.
  const prevCompletionRef = useRef<number>(0);

  const photoInputRef = useRef<HTMLInputElement>(null);

  const { register, handleSubmit, control, reset, setValue, getValues, formState: { errors } } =
    useForm<FormValues>({
      resolver: zodResolver(schema),
      // Первое поле с ошибкой показывает onInvalid: «Пол» — список, сам он
      // фокус от формы не получает.
      shouldFocusError: false,
      defaultValues: formValues(profile),
    });

  // Записанные значения — точка отсчёта полосы «Сохранить».
  const [saved, setSaved] = useState(() => formValues(profile));

  // Live-следим за полями, чтобы прогресс-бар двигался по мере ввода.
  const watchedValues = useWatch({ control });
  const dirty = (Object.keys(saved) as (keyof FormValues)[]).some(
    (key) => (watchedValues[key] ?? "") !== (saved[key] ?? ""),
  );

  const completion = useMemo(() => {
    const isFilled: Record<string, boolean> = {
      avatar:      Boolean(avatarUrl),
      first_name:  Boolean(watchedValues.first_name?.trim()),
      last_name:   Boolean(watchedValues.last_name?.trim()),
      phone:       Boolean(watchedValues.phone?.trim()),
      telegram_id: Boolean(watchedValues.telegram_id?.trim()),
      gender:      Boolean(watchedValues.gender),
      birth_date:  Boolean(watchedValues.birth_date),
      address:     Boolean(watchedValues.address?.trim()),
    };
    const filledCount = COMPLETION_FIELDS.reduce(
      (acc, f) => acc + (isFilled[f.key] ? 1 : 0),
      0,
    );
    const pct = Math.round((filledCount / TOTAL_WEIGHT) * 100);
    const missingSteps = COMPLETION_FIELDS.filter((f) => !isFilled[f.key]);
    return { pct, missingSteps, isFilled };
  }, [watchedValues, avatarUrl]);

  const [initialPct] = useState(completion.pct);
  const meterHidden = meterHiddenChoice ?? initialPct === 100;

  // Инициализируем prevCompletion при первом рендере, чтобы не пускать
  // конфетти у уже-100% юзера сразу после открытия страницы.
  useEffect(() => {
    prevCompletionRef.current = completion.pct;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const displayName =
    [profile.first_name, profile.last_name].filter(Boolean).join(" ") || email;

  // Второй Enter до перерисовки: `isPending` ещё старый, поэтому флаг — в ref.
  const savingRef = useRef(false);

  const onInvalid = (invalid: FieldErrors<FormValues>) => {
    const first = REQUIRED_FIELDS.find((name) => invalid[name]);
    if (first) showField(first);
    toast.error("Профиль не сохранён. Заполните обязательные поля.");
  };

  const onSave = (values: FormValues) => {
    if (savingRef.current) return;
    // Старое значение в другом формате не мешает сохранить остальное.
    if ((values.phone ?? "") !== (saved.phone ?? "") && !isPhoneComplete(values.phone)) {
      showField("phone");
      toast.error(PHONE_INCOMPLETE);
      return;
    }
    savingRef.current = true;
    startTransition(async () => {
      const result = await updateOwnProfile({
        first_name:  values.first_name,
        last_name:   values.last_name,
        phone:       values.phone || null,
        // Подключённый кнопкой ID пишет сервер, форма его не передаёт.
        ...(telegramClientId ? {} : { telegram_id: values.telegram_id || null }),
        gender:      values.gender as Gender,
        birth_date:  values.birth_date || null,
        address:     values.address || null,
      }).finally(() => {
        savingRef.current = false;
      });
      if (result.error) { toast.error(errorText(result.error, "Не удалось сохранить профиль. Попробуйте ещё раз.")); return; }
      // Поправленное, пока шло сохранение, остаётся в полях как новое изменение.
      setSaved(telegramClientId ? { ...values, telegram_id: getValues("telegram_id") } : values);
      // Вход настроили, пока страница была открыта: введённый ID не записан — возвращаем прежний.
      if (result.telegramNote) {
        setValue("telegram_id", saved.telegram_id);
        setSaved({ ...values, telegram_id: saved.telegram_id });
        toast.warning(result.telegramNote, { duration: 15000 });
        return;
      }
      // Один тост: либо праздничный (с конфетти) если только что достигли 100%,
      // либо обычный «обновлено».
      if (completion.pct === 100 && prevCompletionRef.current < 100) {
        void fireConfetti();
        toast.success("Профиль полностью заполнен!", { duration: 4000 });
        setMeterHidden(true);
      } else {
        toast.success("Профиль обновлён");
        // Если пользователь когда-то скрыл meter (был 100%) и теперь снова
        // что-то опустошил — показываем onboarding-карточку обратно.
        if (completion.pct < 100 && meterHidden) setMeterHidden(false);
      }
      prevCompletionRef.current = completion.pct;
    });
  };

  const submitAvatarModal = async () => {
    if (!photoFile) return;
    setUploadingAvatar(true);
    try {
      const supabase = createClient();
      const path = `${profile.id}/avatar`;
      // 60s timeout — если Supabase storage не отвечает (типичный
      // симптом «зависает на загрузке файла»), показываем понятную
      // ошибку вместо вечного спиннера.
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60_000);
      let uploadError: Error | null = null;
      try {
        const { error } = await supabase.storage
          .from("avatars")
          .upload(path, photoFile, {
            upsert: true,
            contentType: photoFile.type,
            // @ts-expect-error — supabase-js v2 поддерживает signal через
            // fetch-init; типы пока не покрывают это поле.
            signal: ctrl.signal,
          });
        if (error) uploadError = new Error(error.message);
      } catch (e) {
        uploadError = e instanceof Error ? e : new Error(String(e));
      } finally {
        clearTimeout(timer);
      }
      if (uploadError) {
        toast.error(
          ctrl.signal.aborted
            ? "Загрузка заняла больше минуты. Проверьте подключение и попробуйте снова."
            : translateError(uploadError.message),
        );
        return;
      }
      const { data: urlData } = supabase.storage.from("avatars").getPublicUrl(path);
      const newUrl = `${urlData.publicUrl}?t=${Date.now()}`;
      const result = await updateOwnProfile({ avatar_url: newUrl });
      if (result.error) {
        toast.error(translateError(result.error));
        return;
      }
      setAvatarUrl(newUrl);
      setPhotoModalOpen(false);
      setPhotoFile(null);
      toast.success("Фото обновлено");
    } finally {
      // Гарантия: спиннер всегда снимается, даже если что-то выше throw'нуло.
      setUploadingAvatar(false);
    }
  };

  const handleEmailChange = async () => {
    const next = contactEmail.trim().toLowerCase();
    if (!next || next === email.toLowerCase()) return;
    setPendingEmailChange(true);
    // Custom flow вместо supabase.auth.updateUser({ email }) — GoTrue
    // emails у нас не настроены, поэтому шлём через свой mailer
    // (см. requestEmailChange + /auth/confirm-email-change).
    const result = await requestEmailChange(next);
    setPendingEmailChange(false);
    if (result.error) {
      toast.error(translateError(result.error));
      return;
    }
    toast.success(
      `На ${next} отправлено письмо с подтверждением. Перейдите по ссылке в письме, чтобы завершить смену.`,
      { duration: 7000 },
    );
  };

  return (
    <ProfilePageFrame>
      {confirmDialog}
      {/* Welcome для новых юзеров — теперь живёт в колокольчике
          (notifications.staff.welcome, добавляется в acceptInvitation).
          Раньше был баннер на этой странице, но перегружал верх.
          `welcomeMode` оставлен для обратной совместимости с legacy
          query-param'ами в чьих-то закладках. */}

      {/* Шапка — стандартная 36/700, без описания и без аватара: большое
          фото есть в первой секции формы. */}
      <Breadcrumbs items={[{ label: "Профиль" }]} />
      <TablePageHeader title="Настройки профиля" />

      {/* Completion meter + friendly onboarding steps. Скрывается, как
          только юзер сохранил профиль на 100% — карточка-онбординг своё
          дело сделала и больше отвлекать не должна. */}
      {!meterHidden && (
        <section className="rounded-[14px] border bg-card p-5 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-foreground leading-tight">
              Заполненность профиля
            </h2>
            <span
              className={`text-[15px] font-bold leading-none ${
                completion.pct === 100 ? "text-emerald-600" : "text-brand"
              }`}
            >
              {completion.pct}%
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                completion.pct === 100 ? "bg-emerald-500" : "bg-brand"
              }`}
              style={{ width: `${completion.pct}%` }}
            />
          </div>
          {completion.missingSteps.length > 0 && (
            <p className="text-[13px] text-muted-foreground leading-snug pt-1">
              {completion.missingSteps[0].key === "telegram_id" && telegramClientId
                ? "Подключите Telegram в «Контактах» — вас пригласят в рабочие чаты команды"
                : completion.missingSteps[0].hint}
            </p>
          )}
        </section>
      )}

      <form
        onSubmit={handleSubmit(onSave, onInvalid)}
        className="flex w-full flex-col gap-5"
      >
        {/* Личные данные с фото */}
        <FormSection
          title="Личные данные"
          // Кто видит данные — важно знать до заполнения; раньше это было
          // подзаголовком страницы (описания под заголовком в DS нет).
          description="Фото, имя, фамилия, пол и дата рождения. Эти данные видят все работодатели в системе"
        >
          {/* Photo block */}
          <div className="flex flex-col items-center gap-3 pb-2">
            <div className="relative">
              {avatarUrl ? (
                <img
                  src={avatarImageUrl(avatarUrl, 256)}
                  alt={displayName}
                  className="w-28 h-28 rounded-full object-cover bg-muted ring-1 ring-border"
                />
              ) : (
                <div className="w-28 h-28 rounded-full bg-muted flex items-center justify-center text-3xl font-semibold text-muted-foreground ring-1 ring-border">
                  {personInitials(displayName)}
                </div>
              )}
              <button
                type="button"
                onClick={() => setPhotoModalOpen(true)}
                className="absolute inset-0 rounded-full bg-black/40 flex items-center justify-center opacity-0 hover:opacity-100 transition-opacity"
                aria-label={avatarUrl ? "Изменить фото" : "Загрузить фото"}
              >
                <Camera className="w-5 h-5 text-white" />
              </button>
            </div>
            <div className="flex items-center gap-3 text-[12px] font-medium">
              <button
                type="button"
                onClick={() => setPhotoModalOpen(true)}
                className="touch-target text-brand hover:underline"
              >
                {avatarUrl ? "Изменить фото" : "Загрузить фото"}
              </button>
              {avatarUrl && (
                <>
                  <span className="text-border" aria-hidden>·</span>
                  <button
                    type="button"
                    onClick={async () => {
                      // Ссылка мелкая и стоит вплотную к «Изменить фото»:
                      // на телефоне легко промахнуться, поэтому спрашиваем.
                      const ok = await confirm({
                        title: "Удалить фото профиля?",
                        description: "Коллеги снова будут видеть ваши инициалы. Новое фото можно загрузить в любой момент.",
                        confirmLabel: "Удалить фото",
                        tone: "destructive",
                      });
                      if (!ok) return;
                      const result = await updateOwnProfile({ avatar_url: null });
                      if (result.error) { toast.error(errorText(result.error, "Не удалось удалить фото. Попробуйте ещё раз.")); return; }
                      setAvatarUrl(null);
                      toast.success("Фото удалено");
                    }}
                    className="touch-target text-muted-foreground hover:text-destructive"
                  >
                    Удалить
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
            <Field id="first_name" label="Имя" required error={errors.first_name?.message}>
              {(fieldProps) => (
                <Input {...fieldProps} aria-required {...register("first_name")} />
              )}
            </Field>
            <Field id="last_name" label="Фамилия" required error={errors.last_name?.message}>
              {(fieldProps) => (
                <Input {...fieldProps} aria-required {...register("last_name")} />
              )}
            </Field>
            <Field id="gender" label="Пол" required error={errors.gender?.message}>
              {(fieldProps) => (
                <Controller
                  control={control}
                  name="gender"
                  render={({ field }) => (
                    <OptionSelect
                      {...fieldProps}
                      aria-required
                      value={field.value}
                      onValueChange={field.onChange}
                      placeholder="Выберите пол"
                      options={GENDER_OPTIONS}
                    />
                  )}
                />
              )}
            </Field>
            {/* Подпись «когда был последний раз изменён». Видна
                только если ДР МЕНЯЛИ (set_at не равен created_at).
                При первом заполнении не показываем — нет смысла
                социально «помечать» нормальное действие. Социальный
                гард от фрода с поздравлениями: повторно перевыставить
                дату чтобы получить подарок второй раз — заметно.
                Сам limit «раз в год» живёт в trg_profiles_birth_date_yearly_limit
                (миграция 142). */}
            <Field
              id="birth_date"
              label="Дата рождения"
              hint={
                profile.birth_date_set_at
                  ? `Изменено ${formatDateCell(profile.birth_date_set_at, "Europe/Moscow")}`
                  : undefined
              }
            >
              {(fieldProps) => (
                <Controller
                  control={control}
                  name="birth_date"
                  render={({ field }) => (
                    <DatePicker
                      {...fieldProps}
                      value={field.value ?? ""}
                      onChange={field.onChange}
                      placeholder="Выберите дату"
                      toDate={new Date()}
                    />
                  )}
                />
              )}
            </Field>
          </div>
        </FormSection>

        {/* Контакты */}
        <FormSection
          title="Контакты"
          description="Телефон, мессенджер, email и адрес проживания"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="phone" className="text-[13px] font-medium">Телефон</Label>
              <Controller
                control={control}
                name="phone"
                render={({ field }) => (
                  <PhoneInput
                    international
                    keepIncomplete
                    id="phone"
                    value={field.value ?? ""}
                    onChange={field.onChange}
                    onBlur={field.onBlur}
                  />
                )}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-[13px] font-medium inline-flex items-center gap-2">
                Email
                {!emailConfirmed && (
                  <StatusBadge tone="warning">Не подтверждён</StatusBadge>
                )}
              </Label>
              <div className="flex items-center gap-2">
                <Input
                  type="email"
                  value={contactEmail}
                  onChange={(e) => setContactEmail(e.target.value)}
                  placeholder="employee@example.com"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleEmailChange}
                  disabled={
                    pendingEmailChange ||
                    !contactEmail.trim() ||
                    contactEmail.trim().toLowerCase() === email.toLowerCase()
                  }
                  className="shrink-0"
                >
                  {pendingEmailChange && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Сменить
                </Button>
              </div>
            </div>
            {telegramClientId ? (
              <div className="space-y-1.5">
                <p className="text-[13px] font-medium leading-none">Telegram</p>
                <ConnectTelegramButton
                  clientId={telegramClientId}
                  connected={Boolean(saved.telegram_id)}
                  onConnected={(id) => {
                    // ID уже записан: полоса «Сохранить» из-за него не появляется.
                    setValue("telegram_id", id);
                    setSaved((prev) => ({ ...prev, telegram_id: id }));
                  }}
                />
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="telegram_id" className="text-[13px] font-medium">Telegram ID</Label>
                <Controller
                  control={control}
                  name="telegram_id"
                  render={({ field }) => (
                    <Input
                      id="telegram_id"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      placeholder="123456789"
                      value={field.value ?? ""}
                      onChange={(e) => field.onChange(e.target.value.replace(/\D+/g, ""))}
                      onBlur={field.onBlur}
                    />
                  )}
                />
                <p className="text-xs text-muted-foreground">
                  Это число, а не имя пользователя. Узнать его можно через бота{" "}
                  <a
                    href="https://t.me/WhatChatIDBot"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-brand underline"
                  >
                    @WhatChatIDBot
                  </a>
                </p>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="address" className="text-[13px] font-medium">Адрес проживания</Label>
              <Input
                id="address"
                placeholder="г. Москва, ул. Примерная, 1"
                {...register("address")}
              />
            </div>
          </div>
        </FormSection>

        {/* Enter в поле сохраняет; видимая кнопка — в полосе внизу. */}
        <button type="submit" tabIndex={-1} aria-hidden className="sr-only" />
        <SaveBar
          dirty={dirty}
          saving={isPending}
          onSave={() => void handleSubmit(onSave, onInvalid)()}
          onReset={() => reset(saved)}
        />
      </form>

      {/* Photo upload modal */}
      <Dialog
        open={photoModalOpen}
        onOpenChange={(open) => {
          setPhotoModalOpen(open);
          if (!open) setPhotoFile(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Фото профиля</DialogTitle>
            <DialogDescription>
              JPG или PNG. Максимальный размер — 5 МБ.
            </DialogDescription>
          </DialogHeader>

          <button
            type="button"
            onClick={() => photoInputRef.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0];
              if (f) setPhotoFile(f);
            }}
            className="flex flex-col items-center justify-center gap-2 h-44 rounded-xl border border-dashed bg-muted/30 hover:bg-muted/60 transition-colors px-4 text-center"
          >
            {photoFile ? (
              <>
                <FileText className="w-8 h-8 text-brand" />
                <p className="text-[13px] font-medium text-foreground max-w-full break-words">
                  {photoFile.name}
                </p>
                <p className="text-xs text-muted-foreground">
                  {(photoFile.size / 1024 / 1024).toFixed(2)} МБ. Нажмите, чтобы выбрать другой файл
                </p>
              </>
            ) : (
              <>
                <Upload className="w-7 h-7 text-muted-foreground/60" />
                <p className="text-[13px] text-muted-foreground">
                  Перетащите файл сюда или нажмите для выбора
                </p>
                <p className="text-xs text-muted-foreground">JPG, PNG до 5 МБ</p>
              </>
            )}
          </button>
          <input
            ref={photoInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) setPhotoFile(f);
              e.target.value = "";
            }}
          />

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setPhotoModalOpen(false)}
              disabled={uploadingAvatar}
            >
              Отмена
            </Button>
            <Button
              onClick={submitAvatarModal}
              disabled={!photoFile || uploadingAvatar}
            >
              {uploadingAvatar && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Загрузить
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </ProfilePageFrame>
  );
}
