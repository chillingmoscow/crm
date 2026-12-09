"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { AlertCircle, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { OptionSelect } from "@/components/ui/option-select";
import { PhoneInput } from "@/components/ui/phone-input";
import { isPhoneComplete, PHONE_INCOMPLETE } from "@/lib/format/phone";
import {
  ProfileTabsList,
  Tabs,
  TabsContent,
  TabsTrigger,
} from "@/components/ui/tabs";
import { useDiscardGuard } from "@/components/shared/discard-changes-dialog";
import { ChatInvitesSwitch } from "./chat-invites-switch";
import { telegramIdError } from "@/lib/people/telegram-id";
import { GENDER_OPTIONS, genderFormField, type Gender } from "@/lib/people/gender";
import {
  createStaffWithoutEmail,
  inviteStaff,
  type PendingInvitation,
  type StaffMember,
} from "../actions";
import { createCasualEmployee, provisionCasualEmployee } from "../casual-actions";

/**
 * Панель «Новый сотрудник» (кнопка «Добавить» в списке сотрудников).
 * Три способа: карточка без входа в Sheerly, приглашение по email и
 * разовый сотрудник с PIN кассы. Пол обязателен в «Создать»: карточку
 * без входа ведёт админ; приглашённый указывает пол сам при первом входе,
 * у разового профиля в Sheerly нет. Панель-форма по правилам
 * `docs/design-system.md` § «Боковая панель»: поля в теле, кнопки только
 * в подвале, PIN разового показывается в этой же панели.
 */

const inviteSchema = z.object({
  email: z.string().email("Некорректный email"),
  roleId: z.string().min(1, "Выберите должность"),
});
type InviteForm = z.infer<typeof inviteSchema>;

const createSchema = z.object({
  firstName: z.string().min(1, "Укажите имя"),
  lastName: z.string().min(1, "Укажите фамилию"),
  gender: genderFormField,
  phone: z.string().optional(),
  roleId: z.string().min(1, "Выберите должность"),
});
type CreateForm = z.infer<typeof createSchema>;

export type AddStaffMode = "manual" | "email" | "casual";
type Role = { id: string; name: string };
type CasualIssued = { name: string; roleName: string; pin: string };

const FORM_ID: Record<AddStaffMode, string> = {
  manual: "add-staff-manual",
  email: "add-staff-invite",
  casual: "add-staff-casual",
};

const hasText = (values: Record<string, string | undefined>) =>
  Object.values(values).some((value) => Boolean(value?.trim()));

async function copyPin(pin: string) {
  try {
    await navigator.clipboard.writeText(pin);
    toast.success("PIN скопирован");
  } catch {
    toast.error("Не удалось скопировать. Выделите код вручную");
  }
}

/**
 * «Добавить → Разовый». Разовый считается добавленным, когда Quick Resto
 * выдал PIN; если Quick Resto не ответил, форма остаётся с повтором, который
 * продолжает ту же попытку (второго сотрудника в кассе не появится).
 */
function useCasualCreate(roles: Role[], onIssued: (value: CasualIssued) => void) {
  const router = useRouter();
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [roleId, setRoleId] = useState("");
  // Разового в чаты зовут осознанно: по умолчанию выключено.
  const [chatInvites, setChatInvites] = useState(false);
  const [telegramId, setTelegramId] = useState("");
  const [telegramError, setTelegramError] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const ready = Boolean(firstName.trim() && lastName.trim() && roleId);
  const submit = () => {
    if (!ready || pending) return;
    const tgError = telegramIdError(telegramId, chatInvites);
    setTelegramError(tgError);
    if (tgError) return;
    // Выключенные приглашения — ID не нужен и не сохраняется.
    const tg = chatInvites ? telegramId : null;
    startTransition(async () => {
      setError(null);
      const result = savedId
        ? await provisionCasualEmployee({ id: savedId, firstName, lastName, chatInvites, telegramId: tg })
        : await createCasualEmployee({ firstName, lastName, roleId, chatInvites, telegramId: tg });
      if (result.id) setSavedId(result.id);
      if (!result.pin) {
        // Связан с сотрудником кассы, чей ПИН в заведении занят: заведён без ПИНа (notice).
        if (!result.error && result.notice) router.refresh();
        setError(result.error ?? result.notice ?? "Quick Resto не ответил");
        return;
      }
      router.refresh();
      if (result.notice) toast.warning(result.notice);
      onIssued({
        name: `${firstName.trim()} ${lastName.trim()}`,
        roleName: roles.find((r) => r.id === roleId)?.name ?? "",
        pin: result.pin,
      });
    });
  };
  return {
    roles,
    firstName,
    setFirstName,
    lastName,
    setLastName,
    roleId,
    setRoleId,
    chatInvites,
    setChatInvites,
    telegramId,
    setTelegramId: (value: string) => {
      setTelegramId(value);
      setTelegramError(null);
    },
    telegramError,
    retry: savedId !== null,
    error,
    pending,
    ready,
    filled: hasText({ firstName, lastName, roleId, telegramId }),
    submit,
  };
}
type CasualCreate = ReturnType<typeof useCasualCreate>;

function CasualCreateFields({ form }: { form: CasualCreate }) {
  const locked = form.retry || form.pending;
  return (
    <form
      id={FORM_ID.casual}
      className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        form.submit();
      }}
    >
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field id="casual-first" label="Имя" required>
          {(control) => (
            <Input
              {...control}
              placeholder="Иван"
              aria-required
              value={form.firstName}
              disabled={locked}
              onChange={(e) => form.setFirstName(e.target.value)}
            />
          )}
        </Field>
        <Field id="casual-last" label="Фамилия" required>
          {(control) => (
            <Input
              {...control}
              placeholder="Иванов"
              aria-required
              value={form.lastName}
              disabled={locked}
              onChange={(e) => form.setLastName(e.target.value)}
            />
          )}
        </Field>
      </div>
      <Field
        id="casual-role"
        label="Должность"
        required
        hint={
          form.roles.length
            ? undefined
            : "Настройте в должности оплату за смену и связь с должностью Quick Resto"
        }
      >
        {(control) => (
          <OptionSelect
            {...control}
            aria-required
            value={form.roleId}
            onValueChange={form.setRoleId}
            disabled={!form.roles.length || locked}
            placeholder={form.roles.length ? "Выберите должность" : "Нет подходящих должностей"}
            options={form.roles.map((r) => ({ value: r.id, label: r.name }))}
          />
        )}
      </Field>
      <ChatInvitesSwitch
        id="casual-chats"
        checked={form.chatInvites}
        onCheckedChange={form.setChatInvites}
        disabled={form.pending}
        telegramId={form.telegramId}
        onTelegramIdChange={form.setTelegramId}
        telegramIdError={form.telegramError}
      />
      {form.error ? (
        <div
          role="alert"
          className="flex gap-2.5 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
          <div className="space-y-1">
            <p className="font-medium">Не удалось завести в Quick Resto</p>
            <p className="text-muted-foreground">{form.error}</p>
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          Без входа в Sheerly. Получит PIN кассы в Quick Resto
        </p>
      )}
    </form>
  );
}

/** PIN, выданный Quick Resto, — экран результата внутри той же панели. */
function CasualPinResult({ issued }: { issued: CasualIssued }) {
  const first = issued.name.split(" ")[0] ?? issued.name;
  return (
    <div className="space-y-5 pt-2">
      <div className="flex justify-center gap-2" role="group" aria-label={`PIN ${issued.pin}`}>
        {issued.pin.split("").map((digit, i) => (
          <span
            key={i}
            aria-hidden
            className="flex h-16 w-[52px] items-center justify-center rounded-lg border bg-muted/60 text-[28px] font-semibold tabular-nums"
          >
            {digit}
          </span>
        ))}
      </div>
      <p className="text-center text-sm leading-relaxed text-muted-foreground">
        Передайте PIN: с ним {first} открывает и закрывает личную смену на кассе. PIN
        останется в списке сотрудников, в столбце «PIN кассы».
      </p>
    </div>
  );
}

export function AddStaffDrawer({
  open,
  onOpenChange,
  roles,
  casualRoles,
  venueId,
  defaultMode,
  canCreate,
  canInvite,
  onInvited,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  roles: Role[];
  /** null — разовые недоступны, вкладки «Разовый» нет. */
  casualRoles: Role[] | null;
  venueId: string;
  defaultMode: AddStaffMode;
  /** «Создать» — people.edit_staff; «Пригласить» и «Разовый» — people.invite_staff (как на сервере). */
  canCreate: boolean;
  canInvite: boolean;
  onInvited: (invitation: PendingInvitation) => void;
  onCreated: (member: StaffMember) => void;
}) {
  const router = useRouter();
  const modes: AddStaffMode[] = [
    ...(canCreate ? (["manual"] as const) : []),
    ...(canInvite ? (["email"] as const) : []),
    ...(canInvite && casualRoles ? (["casual"] as const) : []),
  ];
  const [mode, setMode] = useState<AddStaffMode>(
    modes.includes(defaultMode) ? defaultMode : (modes[0] ?? "manual"),
  );
  const [issued, setIssued] = useState<CasualIssued | null>(null);
  const [pending, startTransition] = useTransition();
  // Штатного в чаты должности обычно зовут сразу — включено по умолчанию.
  const [manualChats, setManualChats] = useState(true);
  const [manualTelegram, setManualTelegram] = useState("");
  const [manualTelegramError, setManualTelegramError] = useState<string | null>(null);
  const [inviteChats, setInviteChats] = useState(true);

  const manual = useForm<CreateForm>({
    resolver: zodResolver(createSchema),
    defaultValues: { firstName: "", lastName: "", gender: "", phone: "", roleId: "" },
  });
  const invite = useForm<InviteForm>({
    resolver: zodResolver(inviteSchema),
    defaultValues: { email: "", roleId: "" },
  });
  const casual = useCasualCreate(casualRoles ?? [], setIssued);

  const busy = pending || casual.pending;
  // Закрытие заполненной формы спрашивает подтверждение. Экран PIN — нет:
  // разовый уже добавлен, PIN остаётся в списке.
  const filled =
    hasText(manual.watch()) || hasText(invite.watch()) || casual.filled || manualTelegram.trim() !== "";
  const { guard, dialog } = useDiscardGuard(!issued && filled);
  const close = () => onOpenChange(false);
  const requestClose = () => {
    if (busy) return;
    if (issued) close();
    else guard(close);
  };

  const onCreate = (values: CreateForm) => {
    const tgError = telegramIdError(manualTelegram, true);
    setManualTelegramError(tgError);
    if (!isPhoneComplete(values.phone)) {
      toast.error(PHONE_INCOMPLETE);
      return;
    }
    if (tgError) return;
    startTransition(async () => {
      const result = await createStaffWithoutEmail({
        firstName: values.firstName,
        lastName: values.lastName,
        gender: values.gender as Gender,
        phone: values.phone || null,
        roleId: values.roleId,
        venueId,
        chatInvites: manualChats,
        telegramId: manualTelegram,
      });
      if (result.error) {
        toast.error(result.error);
        return;
      }
      if (result.member) onCreated(result.member);
      toast.success(`Сотрудник «${values.firstName} ${values.lastName}» добавлен`);
      if (result.notice) toast.warning(result.notice);
      close();
    });
  };

  const onInvite = (values: InviteForm) => {
    startTransition(async () => {
      const result = await inviteStaff({
        email: values.email,
        roleId: values.roleId,
        venueId,
        chatInvites: inviteChats,
      });
      if (result.error) {
        toast.error(result.error);
        return;
      }
      if (result.invitation) onInvited(result.invitation);
      toast.success(`Приглашение отправлено на ${values.email}`);
      close();
      router.refresh();
    });
  };

  const roleOptions = roles.map((r) => ({ value: r.id, label: r.name }));
  const manualErrors = manual.formState.errors;
  const inviteErrors = invite.formState.errors;

  const footer = issued ? (
    <>
      <Button variant="outline" onClick={() => void copyPin(issued.pin)}>
        <Copy />
        Скопировать PIN
      </Button>
      <Button onClick={close}>Готово</Button>
    </>
  ) : (
    <>
      <Button variant="outline" disabled={busy} onClick={requestClose}>
        Отмена
      </Button>
      {mode === "manual" && (
        <Button type="submit" form={FORM_ID.manual} disabled={busy}>
          {pending ? "Создаём…" : "Создать сотрудника"}
        </Button>
      )}
      {mode === "email" && (
        <Button type="submit" form={FORM_ID.email} disabled={busy}>
          {pending ? "Отправляем…" : "Отправить приглашение"}
        </Button>
      )}
      {mode === "casual" && (
        <Button type="submit" form={FORM_ID.casual} disabled={busy || !casual.ready}>
          {casual.pending ? "Создаём…" : casual.retry ? "Повторить" : "Создать подменного"}
        </Button>
      )}
    </>
  );

  return (
    <>
      <EditDrawer
        open={open}
        onOpenChange={(next) => {
          if (next) onOpenChange(true);
          else requestClose();
        }}
        title={issued ? "PIN кассы" : "Новый сотрудник"}
        description={
          issued
            ? [issued.name, issued.roleName, "подменный сотрудник"].filter(Boolean).join(" · ")
            : undefined
        }
        footer={footer}
      >
        {issued ? (
          <CasualPinResult issued={issued} />
        ) : (
          <Tabs value={mode} onValueChange={(v) => setMode(v as AddStaffMode)}>
            <ProfileTabsList>
              {modes.includes("manual") && (
                <TabsTrigger value="manual" disabled={busy}>
                  Создать
                </TabsTrigger>
              )}
              {modes.includes("email") && (
                <TabsTrigger value="email" disabled={busy}>
                  Пригласить
                </TabsTrigger>
              )}
              {modes.includes("casual") && (
                <TabsTrigger value="casual" disabled={busy}>
                  Подменный
                </TabsTrigger>
              )}
            </ProfileTabsList>

            <TabsContent value="manual">
              <form
                id={FORM_ID.manual}
                onSubmit={manual.handleSubmit(onCreate)}
                className="grid gap-5"
              >
                <div className="grid items-start gap-4 sm:grid-cols-2">
                  <Field
                    id="create-first"
                    label="Имя"
                    required
                    error={manualErrors.firstName?.message}
                  >
                    {(control) => (
                      <Input
                        {...control}
                        placeholder="Иван"
                        aria-required
                        {...manual.register("firstName")}
                      />
                    )}
                  </Field>
                  <Field
                    id="create-last"
                    label="Фамилия"
                    required
                    error={manualErrors.lastName?.message}
                  >
                    {(control) => (
                      <Input
                        {...control}
                        placeholder="Иванов"
                        aria-required
                        {...manual.register("lastName")}
                      />
                    )}
                  </Field>
                </div>
                <div className="grid items-start gap-4 sm:grid-cols-2">
                  <Field
                    id="create-gender"
                    label="Пол"
                    required
                    error={manualErrors.gender?.message}
                  >
                    {(control) => (
                      <Controller
                        control={manual.control}
                        name="gender"
                        render={({ field }) => (
                          <OptionSelect
                            {...control}
                            aria-required
                            value={field.value}
                            onValueChange={(v) => field.onChange(v as Gender)}
                            placeholder="Выберите пол"
                            options={GENDER_OPTIONS}
                          />
                        )}
                      />
                    )}
                  </Field>
                  <Field id="create-phone" label="Телефон">
                    {(control) => (
                      <Controller
                        control={manual.control}
                        name="phone"
                        render={({ field }) => (
                          <PhoneInput
                            international
                            keepIncomplete
                            id={control.id}
                            value={field.value ?? ""}
                            onChange={field.onChange}
                            onBlur={field.onBlur}
                          />
                        )}
                      />
                    )}
                  </Field>
                </div>
                <Field
                  id="create-role"
                  label="Должность"
                  required
                  error={manualErrors.roleId?.message}
                >
                  {(control) => (
                    <Controller
                      control={manual.control}
                      name="roleId"
                      render={({ field }) => (
                        <OptionSelect
                          {...control}
                          aria-required
                          value={field.value}
                          onValueChange={field.onChange}
                          placeholder="Выберите должность"
                          options={roleOptions}
                        />
                      )}
                    />
                  )}
                </Field>
                <ChatInvitesSwitch
                  id="create-chats"
                  checked={manualChats}
                  onCheckedChange={setManualChats}
                  disabled={busy}
                  telegramId={manualTelegram}
                  onTelegramIdChange={(value) => {
                    setManualTelegram(value);
                    setManualTelegramError(null);
                  }}
                  telegramIdError={manualTelegramError}
                  telegramAlways
                />
                <p className="text-xs text-muted-foreground">
                  Без входа в Sheerly. Доступ можно выдать позже в карточке
                </p>
              </form>
            </TabsContent>

            <TabsContent value="email">
              <form
                id={FORM_ID.email}
                onSubmit={invite.handleSubmit(onInvite)}
                className="grid gap-5"
              >
                <Field
                  id="inv-email"
                  label="Email сотрудника"
                  required
                  error={inviteErrors.email?.message}
                >
                  {(control) => (
                    <Input
                      {...control}
                      type="email"
                      placeholder="employee@example.com"
                      aria-required
                      {...invite.register("email")}
                    />
                  )}
                </Field>
                <Field
                  id="inv-role"
                  label="Должность"
                  required
                  error={inviteErrors.roleId?.message}
                >
                  {(control) => (
                    <Controller
                      control={invite.control}
                      name="roleId"
                      render={({ field }) => (
                        <OptionSelect
                          {...control}
                          aria-required
                          value={field.value}
                          onValueChange={field.onChange}
                          placeholder="Выберите должность"
                          options={roleOptions}
                        />
                      )}
                    />
                  )}
                </Field>
                <ChatInvitesSwitch
                  id="inv-chats"
                  checked={inviteChats}
                  onCheckedChange={setInviteChats}
                  disabled={busy}
                  hint="Когда сотрудник примет приглашение, бот пришлёт в чат приглашений ссылки в чаты должности"
                />
                <p className="text-xs text-muted-foreground">
                  Сотрудник получит письмо и сам заполнит профиль
                </p>
              </form>
            </TabsContent>

            {casualRoles && (
              <TabsContent value="casual">
                <CasualCreateFields form={casual} />
              </TabsContent>
            )}
          </Tabs>
        )}
      </EditDrawer>
      {dialog}
    </>
  );
}
