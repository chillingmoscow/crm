"use client";

import { useState, useRef } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Loader2, Upload, X, Building2 } from "lucide-react";
import { toast } from "sonner";
import { uploadLogo } from "../actions";
import type { WizardData } from "./wizard";
import { InnInput } from "@/components/org/inn-input";
import { OptionSelect } from "@/components/ui/option-select";
import type { ResolvedParty } from "@/lib/dadata/party";

const schema = z.object({
  accountName: z.string().min(1, "Введите название"),
});

type LegalForm = WizardData["legalForm"];

const LEGAL_FORM_OPTIONS: { value: LegalForm; label: string }[] = [
  { value: "IP",    label: "ИП" },
  { value: "OOO",   label: "ООО" },
  { value: "AO",    label: "АО" },
  { value: "PAO",   label: "ПАО" },
  { value: "NKO",   label: "НКО" },
  { value: "OTHER", label: "Иное" },
];

type Form = z.infer<typeof schema>;

interface Props {
  data: WizardData;
  onUpdate: (patch: Partial<WizardData>) => void;
  onNext: () => void | Promise<void>;
  onBack: () => void;
  stepLabel?: string;
  hideBack?: boolean;
  /** Hide the «Из DaData» button when the API key isn't configured. */
  dadataEnabled?: boolean;
}

export function StepAccount({
  data,
  onUpdate,
  onNext,
  onBack,
  stepLabel = "Шаг 2 из 5",
  hideBack = false,
  dadataEnabled = true,
}: Props) {
  const [uploading, setUploading] = useState(false);
  const [logoPreview, setLogoPreview] = useState<string | null>(data.accountLogoUrl);
  const fileRef = useRef<HTMLInputElement>(null);

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<Form>({
    resolver: zodResolver(schema),
    defaultValues: { accountName: data.accountName },
  });

  const accountNameValue = watch("accountName");
  const canSubmit = accountNameValue.trim().length > 0 && !isSubmitting && !uploading;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setLogoPreview(URL.createObjectURL(file));
    setUploading(true);

    const fd = new FormData();
    fd.append("file", file);
    const { url, error } = await uploadLogo(fd);

    setUploading(false);
    if (error) {
      toast.error(error);
      setLogoPreview(data.accountLogoUrl);
      return;
    }
    onUpdate({ accountLogoUrl: url });
  };

  const onSubmit = async (values: Form) => {
    onUpdate({ accountName: values.accountName });
    await onNext();
  };

  return (
    <div className="bg-card rounded-2xl border border-border shadow-sm">

      {/* Header */}
      <div className="px-8 pt-8 pb-6 border-b border-border">
        <div className="flex items-center justify-between mb-5">
          <div className="w-12 h-12 rounded-2xl bg-brand/10 flex items-center justify-center">
            <Building2 className="w-6 h-6 text-brand" />
          </div>
          <span className="text-xs font-medium text-muted-foreground bg-muted/50 px-3 py-1 rounded-full">
            {stepLabel}
          </span>
        </div>
        <h1 className="text-2xl font-semibold text-foreground mb-1">Профиль аккаунта</h1>
        <p className="text-sm text-muted-foreground">Как называется ваш бренд или заведение?</p>
      </div>

      {/* Body */}
      <form onSubmit={handleSubmit(onSubmit)}>
        <div className="px-8 py-6 space-y-5">

          {/* Logo */}
          <div className="space-y-1.5">
            <label className="text-sm font-medium text-foreground">Логотип</label>
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="relative w-[72px] h-[72px] rounded-2xl border-2 border-dashed border-border
                           hover:border-brand/60 transition-colors duration-150 overflow-hidden
                           flex items-center justify-center bg-muted/50 shrink-0"
              >
                {logoPreview ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={logoPreview} alt="logo" className="w-full h-full object-cover" />
                ) : (
                  <Upload className="w-5 h-5 text-muted-foreground" />
                )}
                {uploading && (
                  <div className="absolute inset-0 bg-card/80 flex items-center justify-center">
                    <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
                  </div>
                )}
              </button>

              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  disabled={uploading}
                  className="h-9 px-4 rounded-xl border border-border bg-card hover:bg-muted/50
                             text-foreground text-sm font-medium transition-colors duration-150
                             disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Загрузить
                </button>
                {logoPreview && (
                  <button
                    type="button"
                    onClick={() => {
                      setLogoPreview(null);
                      onUpdate({ accountLogoUrl: null });
                    }}
                    className="h-9 px-4 rounded-xl hover:bg-muted text-muted-foreground text-sm font-medium
                               transition-colors duration-150 flex items-center gap-1.5"
                  >
                    <X className="w-3.5 h-3.5" />
                    Удалить
                  </button>
                )}
                <p className="text-xs text-muted-foreground">PNG, JPG до 5 МБ</p>
              </div>
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={handleFileChange}
            />
          </div>

          {/* Name */}
          <div className="space-y-1.5">
            <label htmlFor="accountName" className="text-sm font-medium text-foreground">
              Название аккаунта <span className="text-muted-foreground font-normal">*</span>
            </label>
            <input
              id="accountName"
              placeholder="Например: Ресторан «Берёзка» или Иванов Иван"
              className={[
                "h-12 w-full rounded-xl border px-4 text-base sm:text-sm bg-card",
                "placeholder:text-muted-foreground outline-none transition-colors duration-150",
                errors.accountName
                  ? "border-destructive/50 focus:border-destructive focus:ring-2 focus:ring-destructive/20"
                  : "border-border hover:border-foreground/20 focus:border-brand focus:ring-2 focus:ring-brand/20",
              ].join(" ")}
              {...register("accountName")}
            />
            {errors.accountName && (
              <p className="text-xs text-destructive">{errors.accountName.message}</p>
            )}
            <p className="text-xs text-muted-foreground">
              Название бренда или ваше имя — видно только вам и вашим сотрудникам
            </p>
          </div>

          {/* Legal entity (optional). Pre-fills via DaData if INN is given;
               otherwise the RPC creates a stub the owner can edit later. */}
          <div className="space-y-3 pt-3 border-t border-border">
            <div>
              <label className="text-sm font-medium text-foreground">
                Юрлицо
              </label>
              <p className="text-xs text-muted-foreground mt-0.5">
                Можно пропустить — заполните позже в разделе «Юридические лица». Если знаете
                ИНН, нажмите «Из DaData» — реквизиты подтянутся автоматически.
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="legalInn" className="text-xs font-medium text-muted-foreground">
                ИНН
              </label>
              <InnInput
                id="legalInn"
                value={data.legalInn}
                onChange={(v) => onUpdate({ legalInn: v })}
                onParty={(party: ResolvedParty) =>
                  onUpdate({
                    legalInn:  party.inn,
                    legalName: party.name,
                    legalForm: party.legalForm,
                  })
                }
                hideLookupButton={!dadataEnabled}
              />
            </div>

            <div className="grid grid-cols-[1fr_120px] gap-3">
              <div className="space-y-1.5">
                <label htmlFor="legalName" className="text-xs font-medium text-muted-foreground">
                  Полное наименование
                </label>
                <input
                  id="legalName"
                  value={data.legalName}
                  onChange={(e) => onUpdate({ legalName: e.target.value })}
                  placeholder='ООО "Хорошее" / ИП Иванов И.И.'
                  className="h-10 w-full rounded-xl border border-border hover:border-foreground/20 focus:border-brand focus:ring-2 focus:ring-brand/20 px-3 text-base sm:text-sm bg-card outline-none transition-colors duration-150"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="legalForm" className="text-xs font-medium text-muted-foreground">
                  Форма
                </label>
                <OptionSelect
                  id="legalForm"
                  value={data.legalForm}
                  onValueChange={(v) => onUpdate({ legalForm: v as LegalForm })}
                  options={LEGAL_FORM_OPTIONS}
                  className="h-10 w-full rounded-xl border-border hover:border-foreground/20 focus:border-brand focus:ring-2 focus:ring-brand/20 bg-card"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-8 pb-8 flex gap-3">
          {!hideBack ? (
            <button
              type="button"
              onClick={onBack}
              className="h-12 flex-1 rounded-xl border border-border bg-card hover:bg-muted/50
                         text-foreground text-sm font-medium transition-colors duration-150"
            >
              Назад
            </button>
          ) : null}
          <button
            type="submit"
            disabled={!canSubmit}
            className={`h-12 rounded-xl bg-brand hover:bg-brand-hover text-brand-foreground text-sm
                       font-medium transition-colors duration-150 flex items-center justify-center
                       disabled:opacity-50 disabled:cursor-not-allowed ${hideBack ? "w-full" : "flex-1"}`}
          >
            {isSubmitting && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
            Далее
          </button>
        </div>
      </form>
    </div>
  );
}
