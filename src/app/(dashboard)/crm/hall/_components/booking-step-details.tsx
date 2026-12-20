"use client";

import { useId, useState, type ReactNode } from "react";
import { Car, Check, CircleCheck } from "lucide-react";
import { ExpandPanel } from "@/components/shared/overview-toggle";
import { formatRub } from "@/components/shared/money";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PhoneInput } from "@/components/ui/phone-input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { formatDayMonth } from "@/lib/format/date";
import type { BookingGuest } from "@/lib/hall/booking";
import { eventTermsInput, type EventTermsDraft } from "@/lib/hall/event";
import type { Channel } from "@/lib/hall/types";
import { cn } from "@/lib/utils";
import { CHANNEL } from "./reservations-view";

export type BookingChannel = Exclude<Channel, "walk_in">;
export type DepositMode = "calc" | "custom" | "none";

export type DetailsValue = {
  /** E.164 или пусто. */
  phone: string;
  rulesAck: boolean;
  /** Номера машин в брони (отмеченные чипы). */
  cars: string[];
  /** Номера, добавленные сейчас (их ещё нет в карточке гостя). */
  newCars: string[];
  /** Запомнить новые номера в карточке гостя (по умолчанию нет: мог приехать на чужой машине). */
  carsToGuest: boolean;
  hookah: boolean;
  /** «Что приготовить» к кальяну; при включённом кальяне обязательно (`hookahMixError`). */
  hookahMix: string;
  channel: BookingChannel;
  wishes: string;
  depositMode: DepositMode;
  depositAmount: string;
  depositReason: string;
  /** «Условия» мероприятия (резерв на 2+ стола); у одного стола не показываются. */
  terms: EventTermsDraft;
};

/** Поле «Что приготовить» — «Готово» с пустым полем переводит фокус сюда (панель резерва одна на экран). */
export const HOOKAH_MIX_ID = "booking-hookah-mix";

/** Пустые «Условия» — по умолчанию у нового мероприятия. */
export const EMPTY_TERMS: EventTermsDraft = { deposit: "", prepayment: "", note: "" };

const CHANNELS: BookingChannel[] = ["call", "telegram", "whatsapp", "instagram"];
const PLATE_MAX = 12;

/** У гостя нет телефона — спросить его после брони. */
export function needsPhone(guest: BookingGuest): boolean {
  if (guest.kind === "existing") return !guest.guest.hasPhone;
  return !(guest.contactKind === "phone" && guest.contact.trim());
}

/**
 * Шаг «Детали» — после создания брони: телефон (если его нет), правила,
 * машины, кальян к приходу, депозит VIP (у мероприятия — «Условия»), откуда
 * бронь и пожелания.
 */
export function BookingStepDetails({
  banner,
  guest,
  value,
  onChange,
  startLabel,
  deposit,
  event,
  error,
  hookahError = null,
}: {
  banner: { title: string; line: string };
  guest: BookingGuest;
  value: DetailsValue;
  onChange: (patch: Partial<DetailsValue>) => void;
  /** «20:00» — к чему готовить кальян. */
  startLabel: string;
  /** Расчётный депозит VIP: сумма и как посчитан; null — VIP-столов нет. */
  deposit: { amount: number; note: string } | null;
  /** Мероприятие (2+ стола): вместо депозита VIP — «Условия». */
  event: boolean;
  error: string | null;
  /** Ошибка «Что приготовить» — показывается после нажатия «Готово». */
  hookahError?: string | null;
}) {
  const id = useId();
  const known = guest.kind === "existing" && (guest.guest.flags.regular || guest.guest.rulesAckAt !== null) ? guest.guest : null;
  const guestCars = guest.kind === "existing" ? guest.guest.cars : [];
  const allCars = [...new Set([...guestCars, ...value.newCars])];
  const addPlate = (p: string) => {
    if (allCars.includes(p)) {
      if (!value.cars.includes(p)) onChange({ cars: [...value.cars, p] });
      return;
    }
    onChange({ newCars: [...value.newCars, p], cars: [...value.cars, p] });
  };
  const toggleCar = (c: string) =>
    onChange({ cars: value.cars.includes(c) ? value.cars.filter((x) => x !== c) : [...value.cars, c] });

  return (
    <>
      <div className="motion-rise flex items-start gap-3 rounded-[10px] bg-emerald-500/10 px-3.5 py-3 text-[13px] text-emerald-900 dark:text-emerald-200">
        <CircleCheck className="mt-px size-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
        <div>
          <div className="text-sm font-semibold">{banner.title}</div>
          <div>{banner.line}</div>
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-[13px] text-destructive">
          {error}
        </p>
      )}

      {needsPhone(guest) && (
        <DrawerSection title="Телефон гостя">
          <div>
            <PhoneInput
              aria-label="Телефон гостя"
              placeholder="+7 (___) ___-__-__"
              value={value.phone}
              onChange={(phone) => onChange({ phone })}
            />
            <p className="mt-2 text-xs text-muted-foreground">Без телефона гостя не найти в Quick Resto и приложении Chilling</p>
          </div>
        </DrawerSection>
      )}

      <DrawerSection title="Правила заведения">
        {known ? (
          <div className="flex items-start gap-2.5 rounded-lg bg-muted p-3">
            <Check className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <div>
              <div className="text-sm font-medium">Гость уже знаком с правилами</div>
              <div className="text-xs text-muted-foreground">
                {known.flags.regular ? "Постоянный гость" : `Отмечено ${formatDayMonth(known.rulesAckAt) ?? ""}`}
              </div>
            </div>
          </div>
        ) : (
          <SwitchRow
            id={`${id}-rules`}
            checked={value.rulesAck}
            onChange={(rulesAck) => onChange({ rulesAck })}
            title="Гость ознакомлен с правилами"
            sub="Время за столом, депозит, количество кальянов. Запомним в карточке гостя"
          />
        )}
      </DrawerSection>

      <DrawerSection
        title="Автомобиль"
        actions={<span className="text-[13px] text-muted-foreground">для пропуска</span>}
      >
        <CarsPicker
          cars={allCars}
          selected={value.cars}
          onToggle={toggleCar}
          onAdd={addPlate}
          // И у нового гостя: карточка создана вместе с резервом, номер можно записать в неё.
          remember={value.newCars.some((c) => value.cars.includes(c))
            ? { value: value.carsToGuest, onChange: (carsToGuest) => onChange({ carsToGuest }) }
            : null}
        />
      </DrawerSection>

      <DrawerSection title="Кальян к приходу">
        <div className="space-y-3">
          <SwitchRow
            id={`${id}-hookah`}
            checked={value.hookah}
            onChange={(hookah) => onChange({ hookah })}
            title={`Подготовить к ${startLabel}`}
          />
          <ExpandPanel open={value.hookah}>
            {/* «Что приготовить» обязательно (варианта «На выбор мастера» нет с 01.12.2026):
                мастер не гадает; гость не уточнил — «как всегда». */}
            <Field id={HOOKAH_MIX_ID} label="Что приготовить" required error={hookahError ?? undefined} className="pt-1">
              {(control) => (
                <Input
                  {...control}
                  autoComplete="off"
                  placeholder="Например: двойное яблоко, крепкий или «как всегда»"
                  maxLength={200}
                  value={value.hookahMix}
                  onChange={(e) => onChange({ hookahMix: e.target.value })}
                />
              )}
            </Field>
          </ExpandPanel>
        </div>
      </DrawerSection>

      {event ? (
        <EventTermsSection value={value.terms} onChange={(terms) => onChange({ terms })} />
      ) : deposit && <DepositSection id={id} deposit={deposit} value={value} onChange={onChange} />}

      <DrawerSection title="Откуда резерв">
        <div role="group" aria-label="Откуда резерв" className="flex flex-wrap gap-2">
          {CHANNELS.map((c) => (
            <Chip key={c} on={value.channel === c} onClick={() => onChange({ channel: c })}>
              {CHANNEL[c].icon}
              {CHANNEL[c].label}
            </Chip>
          ))}
        </div>
      </DrawerSection>

      <DrawerSection title="Пожелания">
        <Textarea
          aria-label="Пожелания"
          placeholder="Например: будет торт, отмечают день рождения"
          maxLength={2000}
          value={value.wishes}
          onChange={(e) => onChange({ wishes: e.target.value })}
        />
      </DrawerSection>
    </>
  );
}

function DepositSection({
  id,
  deposit,
  value,
  onChange,
}: {
  id: string;
  deposit: { amount: number; note: string };
  value: DetailsValue;
  onChange: (patch: Partial<DetailsValue>) => void;
}) {
  const link = "text-[13px] text-brand hover:underline focus-visible:outline-none focus-visible:underline";
  const mode = value.depositMode;
  return (
    <DrawerSection
      title="Депозит VIP"
      actions={
        mode === "calc" ? (
          <>
            <button type="button" className={link} onClick={() => onChange({ depositMode: "custom", depositAmount: String(deposit.amount) })}>
              Изменить сумму
            </button>
            <span className="text-muted-foreground/50">·</span>
            <button type="button" className={link} onClick={() => onChange({ depositMode: "none" })}>
              Без депозита
            </button>
          </>
        ) : (
          <button type="button" className={link} onClick={() => onChange({ depositMode: "calc", depositReason: "" })}>
            Вернуть расчёт
          </button>
        )
      }
    >
      <div className="space-y-4">
        <div>
          <div className={cn("text-2xl font-semibold tabular-nums", mode !== "calc" && "text-muted-foreground line-through decoration-1")}>
            {formatRub(deposit.amount)}
          </div>
          <div className="text-xs text-muted-foreground">{mode === "none" ? "Без депозита" : deposit.note}</div>
        </div>
        <ExpandPanel open={mode !== "calc"}>
          <div className={cn("grid gap-3", mode === "custom" ? "grid-cols-[140px_1fr]" : "grid-cols-1")}>
            {mode === "custom" && (
              <div>
                <label htmlFor={`${id}-amount`} className="mb-2 block text-sm font-medium">Сумма, ₽</label>
                <Input
                  id={`${id}-amount`}
                  inputMode="numeric"
                  autoComplete="off"
                  value={value.depositAmount}
                  aria-invalid={depositAmountValue(value.depositAmount) === null || undefined}
                  onChange={(e) => onChange({ depositAmount: e.target.value })}
                />
              </div>
            )}
            <div>
              <label htmlFor={`${id}-reason`} className="mb-2 block text-sm font-medium">Причина</label>
              <Input
                id={`${id}-reason`}
                autoComplete="off"
                maxLength={500}
                placeholder={mode === "none" ? "Например: день рождения владельца" : "Например: постоянный гость"}
                value={value.depositReason}
                onChange={(e) => onChange({ depositReason: e.target.value })}
              />
            </div>
          </div>
        </ExpandPanel>
      </div>
    </DrawerSection>
  );
}

/**
 * «Условия» мероприятия: депозит, предоплата (только пометка) и комментарий —
 * всё необязательно. Общий для шага «Детали» и «Изменить».
 */
export function EventTermsSection({ value, onChange }: { value: EventTermsDraft; onChange: (next: EventTermsDraft) => void }) {
  const id = useId();
  // Неверная сумма — у своего поля: подсветка и текст «Проверьте сумму».
  const bad = (field: "deposit" | "prepayment") => eventTermsInput({ ...EMPTY_TERMS, [field]: value[field] }) === null;
  const badDeposit = bad("deposit");
  const badPrepayment = bad("prepayment");
  return (
    <DrawerSection title="Условия">
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor={`${id}-deposit`} className="mb-2 block text-sm font-medium">Депозит, ₽</label>
            <Input
              id={`${id}-deposit`}
              inputMode="decimal"
              autoComplete="off"
              value={value.deposit}
              aria-invalid={badDeposit ? true : undefined}
              aria-describedby={badDeposit ? `${id}-deposit-error` : undefined}
              onChange={(e) => onChange({ ...value, deposit: e.target.value })}
            />
            {badDeposit && <FieldError id={`${id}-deposit-error`} />}
          </div>
          <div>
            <label htmlFor={`${id}-prepayment`} className="mb-2 block text-sm font-medium">Предоплата, ₽</label>
            <Input
              id={`${id}-prepayment`}
              inputMode="decimal"
              autoComplete="off"
              value={value.prepayment}
              aria-invalid={badPrepayment ? true : undefined}
              aria-describedby={badPrepayment ? `${id}-prepayment-error ${id}-prepayment-note` : `${id}-prepayment-note`}
              onChange={(e) => onChange({ ...value, prepayment: e.target.value })}
            />
            {badPrepayment && <FieldError id={`${id}-prepayment-error`} />}
            <p id={`${id}-prepayment-note`} className="mt-2 text-xs text-muted-foreground">Только пометка — в счёт не уходит</p>
          </div>
        </div>
        <div>
          <label htmlFor={`${id}-note`} className="mb-2 block text-sm font-medium">Комментарий к условиям</label>
          <Textarea
            id={`${id}-note`}
            maxLength={500}
            placeholder="Например: банкет, меню согласовано"
            value={value.note}
            onChange={(e) => onChange({ ...value, note: e.target.value })}
          />
        </div>
      </div>
    </DrawerSection>
  );
}

/** Неверная сумма под полем «Условий» — те же слова, что у базы. */
function FieldError({ id }: { id: string }) {
  return <p id={id} className="mt-2 text-xs text-destructive">Проверьте сумму</p>;
}

/** «9 000» / «9000» → 9000; пусто или не число — null. */
export function depositAmountValue(text: string): number | null {
  const s = text.replace(/[\s ₽]/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return Number(s);
}

function SwitchRow({
  id,
  checked,
  onChange,
  title,
  sub,
}: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  title: string;
  sub?: string;
}) {
  return (
    <div className="flex items-start gap-3">
      <Switch id={id} checked={checked} onCheckedChange={onChange} className="mt-0.5" />
      <label htmlFor={id} className="cursor-pointer">
        <span className="block text-sm font-medium">{title}</span>
        {sub && <span className="block text-xs text-muted-foreground">{sub}</span>}
      </label>
    </div>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] transition-colors duration-200 [&_svg]:size-3.5",
        "hover:border-foreground/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        on ? "border-brand bg-brand/10 text-brand hover:border-brand" : "text-muted-foreground",
      )}
    >
      {children}
    </button>
  );
}

/**
 * Номера машин для пропуска: чипы (отмеченные — в резерве) и поле «+ номер».
 * Новый номер добавляется и сразу отмечается; сохранится и в карточке гостя.
 * Общий для шага «Детали» новой брони и «Правки резерва».
 */
export function CarsPicker({ cars, selected, onToggle, onAdd, remember = null }: {
  /** Все номера-чипы: гостя, резерва и добавленные сейчас. */
  cars: string[];
  selected: string[];
  onToggle: (plate: string) => void;
  /** Новый номер (уже в верхнем регистре, без пробелов). */
  onAdd: (plate: string) => void;
  /** Есть новые номера у гостя из базы — переключатель «Запомнить в карточке гостя». */
  remember?: { value: boolean; onChange: (value: boolean) => void } | null;
}) {
  const rememberId = useId();
  const [plate, setPlate] = useState("");
  const add = () => {
    const p = plate.trim().toUpperCase().replace(/\s+/g, "");
    if (!p) return;
    setPlate("");
    onAdd(p);
  };
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {cars.map((c) => {
          const on = selected.includes(c);
          return (
            <button
              key={c}
              type="button"
              aria-pressed={on}
              onClick={() => onToggle(c)}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 font-mono text-[13px] tracking-wide transition-colors duration-200",
                "hover:border-foreground/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5",
                on ? "border-brand bg-brand/10 text-brand hover:border-brand" : "text-muted-foreground",
              )}
            >
              <Car />
              {c}
            </button>
          );
        })}
        <input
          aria-label="Номер автомобиля"
          placeholder="+ номер"
          maxLength={PLATE_MAX}
          value={plate}
          onChange={(e) => setPlate(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          onBlur={add}
          className="h-8 w-36 rounded-full border border-dashed border-input bg-transparent px-3 font-mono text-base sm:text-[13px] uppercase tracking-wide outline-none transition-colors placeholder:normal-case placeholder:tracking-normal placeholder:text-muted-foreground focus:border-solid focus:border-brand focus:ring-2 focus:ring-brand/30"
        />
      </div>
      {remember && (
        // Переключатель рядом с подписью, а не внутри неё: внутри клик по бегунку
        // подпись повторяет — и переключатель тут же возвращается обратно.
        <div className="mt-3 flex items-center justify-between gap-3 text-[13px]">
          <label htmlFor={rememberId} className="cursor-pointer">
            Запомнить новый номер в карточке гостя
            <span className="block text-xs text-muted-foreground">Не включайте, если приехал на чужом автомобиле или такси</span>
          </label>
          <Switch id={rememberId} checked={remember.value} onCheckedChange={remember.onChange} />
        </div>
      )}
    </div>
  );
}
