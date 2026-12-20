"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Loader2, UserPlus, Users, CheckCircle } from "lucide-react";
import { toast } from "sonner";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { sendInvitation } from "../actions";

const schema = z.object({
  email:  z.string().email("Некорректный email"),
  roleId: z.string().min(1, "Выберите роль"),
});

type Form = z.infer<typeof schema>;

interface Invited {
  email: string;
  roleName: string;
}

interface Props {
  venueId: string;
  roles: { id: string; name: string; code: string }[];
  onNext: () => void;
  onSkip: () => void;
  stepLabel?: string;
}

export function StepStaff({ venueId, roles, onNext, onSkip, stepLabel = "Шаг 4 из 5" }: Props) {
  const [invited, setInvited] = useState<Invited[]>([]);
  const [loading, setLoading] = useState(false);

  const { register, handleSubmit, setValue, reset, formState: { errors } } = useForm<Form>({
    resolver: zodResolver(schema),
    defaultValues: { email: "", roleId: "" },
  });

  const onSubmit = async (values: Form) => {
    setLoading(true);
    const { error } = await sendInvitation({
      email: values.email,
      roleId: values.roleId,
      venueId,
    });
    setLoading(false);

    if (error) {
      toast.error(error);
      return;
    }

    const role = roles.find((r) => r.id === values.roleId);
    setInvited((prev) => [...prev, { email: values.email, roleName: role?.name ?? "" }]);
    toast.success(`Приглашение отправлено на ${values.email}`);
    reset();
  };

  return (
    <div className="bg-card rounded-2xl border border-border shadow-sm">

      {/* Header */}
      <div className="px-8 pt-8 pb-6 border-b border-border">
        <div className="flex items-center justify-between mb-5">
          <div className="w-12 h-12 rounded-2xl bg-brand/10 flex items-center justify-center">
            <Users className="w-6 h-6 text-brand" />
          </div>
          <span className="text-xs font-medium text-muted-foreground bg-muted/50 px-3 py-1 rounded-full">
            {stepLabel}
          </span>
        </div>
        <h1 className="text-2xl font-semibold text-foreground mb-1">Пригласить сотрудников</h1>
        <p className="text-sm text-muted-foreground">Необязательный шаг — можно добавить позже в настройках</p>
      </div>

      {/* Body */}
      <div className="px-8 py-6 space-y-5">

        {/* Invited list */}
        {invited.length > 0 && (
          <div className="rounded-xl bg-muted/50 px-4 py-3 space-y-2">
            {invited.map((inv) => (
              <div key={inv.email} className="flex items-center gap-2.5">
                <CheckCircle className="w-4 h-4 text-green-600 dark:text-green-400 shrink-0" />
                <span className="flex-1 truncate text-sm text-foreground">{inv.email}</span>
                <span className="text-xs font-medium text-muted-foreground bg-card border border-border
                                 px-2.5 py-0.5 rounded-full shrink-0">
                  {inv.roleName}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Form */}
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="email" className="text-sm font-medium text-foreground">
              Email сотрудника
            </label>
            <input
              id="email"
              type="email"
              placeholder="employee@example.com"
              className={`h-12 w-full rounded-xl border px-4 text-base sm:text-sm
                         placeholder:text-muted-foreground outline-none transition-colors duration-150
                         ${errors.email
                           ? "border-destructive/50 focus:border-destructive focus:ring-2 focus:ring-destructive/20"
                           : "border-border focus:border-brand focus:ring-2 focus:ring-brand/20"
                         }`}
              {...register("email")}
            />
            {errors.email && (
              <p className="text-xs text-destructive">{errors.email.message}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="text-sm font-medium text-foreground">Роль</label>
            <Select onValueChange={(v) => setValue("roleId", v)}>
              <SelectTrigger className={`h-12 rounded-xl text-sm transition-colors duration-150
                ${errors.roleId
                  ? "border-destructive/50 focus:border-destructive focus:ring-2 focus:ring-destructive/20"
                  : "border-border focus:border-brand focus:ring-2 focus:ring-brand/20"
                }`}
              >
                <SelectValue placeholder="Выберите роль" />
              </SelectTrigger>
              <SelectContent className="rounded-xl border-border shadow-lg">
                {roles.map((r) => (
                  <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {errors.roleId && (
              <p className="text-xs text-destructive">{errors.roleId.message}</p>
            )}
          </div>

          <button
            type="submit"
            disabled={loading}
            className="h-12 w-full rounded-xl border border-border bg-card hover:bg-muted/50
                       text-foreground text-sm font-medium transition-colors duration-150
                       flex items-center justify-center gap-2
                       disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading
              ? <Loader2 className="w-4 h-4 animate-spin" />
              : <UserPlus className="w-4 h-4" />
            }
            Отправить приглашение
          </button>
        </form>
      </div>

      {/* Footer */}
      <div className="px-8 pb-8 flex gap-3">
        <button
          type="button"
          onClick={onSkip}
          className="h-12 flex-1 rounded-xl hover:bg-muted text-muted-foreground text-sm font-medium
                     transition-colors duration-150"
        >
          Пропустить
        </button>
        <button
          type="button"
          onClick={onNext}
          disabled={invited.length === 0}
          className="h-12 flex-1 rounded-xl bg-brand hover:bg-brand-hover text-brand-foreground text-sm
                     font-medium transition-colors duration-150
                     disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {invited.length > 0 ? `Далее (${invited.length})` : "Далее"}
        </button>
      </div>
    </div>
  );
}
