"use server";

import { revalidatePath } from "next/cache";

import { errorText } from "@/lib/actions/error-text";
import { writeAuditEvent } from "@/lib/audit/write";
import {
  CERTIFICATE_ALERT_DAYS,
  certificateKindLabel,
  isCertificateKind,
  type CertificateKind,
} from "@/lib/finance/certificates";
import { asLooseDb } from "@/lib/supabase/loose";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { createClient, getCachedActiveAccountId, getCachedUser } from "@/lib/supabase/server";
import { todayIso } from "@/lib/finance/today";

export type CounterpartyCertificate = {
  id: string;
  kind: CertificateKind;
  number: string | null;
  product: string | null;
  validFrom: string | null;
  validUntil: string | null;
  fileId: string | null;
  note: string | null;
  /** Позиции номенклатуры, на которые выдан документ. */
  items: CertificateItem[];
};

export type CertificateItem = { id: string; name: string; kind: string; archived: boolean };

type CertificateRow = {
  id: string;
  account_id: string;
  counterparty_id: string;
  kind: CertificateKind;
  number: string | null;
  product: string | null;
  valid_from: string | null;
  valid_until: string | null;
  file_id: string | null;
  note: string | null;
};

const NO_ROW = "Не удалось сохранить: нет прав или запись уже удалена. Обновите страницу";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function fromRow(row: CertificateRow, items: CertificateItem[] = []): CounterpartyCertificate {
  return {
    items,
    id: row.id,
    kind: row.kind,
    number: row.number,
    product: row.product,
    validFrom: row.valid_from,
    validUntil: row.valid_until,
    fileId: row.file_id,
    note: row.note,
  };
}

/** Короткое имя записи для журнала: «Сертификат соответствия № 123». */
function journalName(kind: string, number: string | null): string {
  return `${certificateKindLabel(kind)}${number ? ` № ${number}` : ""}`;
}

/** null — не удалось загрузить (карточка покажет ошибку, а не «пока нет»). */
export async function listCounterpartyCertificates(
  counterpartyId: string,
): Promise<CounterpartyCertificate[] | null> {
  const supabase = asLooseDb(await createClient());
  const { data, error } = await supabase
    .from<CertificateRow[]>("counterparty_certificates")
    .select("id, account_id, counterparty_id, kind, number, product, valid_from, valid_until, file_id, note")
    .eq("counterparty_id", counterpartyId)
    .order("valid_until", { ascending: true, nullsFirst: false });
  if (error) return null;
  const rows = data ?? [];
  const itemsByCertificate = new Map<string, CertificateItem[]>();
  if (rows.length > 0) {
    const { data: links } = await supabase
      .from<
        {
          certificate_id: string;
          ingredient: { id: string; name: string; kind: string; archived_at: string | null } | null;
        }[]
      >("counterparty_certificate_items")
      .select("certificate_id, ingredient:ingredients!counterparty_certificate_items_ingredient_fkey(id, name, kind, archived_at)")
      .in(
        "certificate_id",
        rows.map((row) => row.id),
      );
    for (const link of links ?? []) {
      if (!link.ingredient) continue;
      const list = itemsByCertificate.get(link.certificate_id) ?? [];
      list.push({
        id: link.ingredient.id,
        name: link.ingredient.name,
        kind: link.ingredient.kind,
        archived: Boolean(link.ingredient.archived_at),
      });
      itemsByCertificate.set(link.certificate_id, list);
    }
  }
  return rows.map((row) => fromRow(row, itemsByCertificate.get(row.id) ?? []));
}

export type CertificateProductOption = { id: string; name: string; kind: string; article: string | null };

/** Позиции номенклатуры для выбора в форме сертификата (без архивных). */
export async function listCertificateProductOptions(): Promise<CertificateProductOption[] | null> {
  try {
    const supabase = asLooseDb(await createClient());
    const rows = await fetchAllRows(() =>
      supabase
        .from<{ id: string; name: string; kind: string; article: string | null }[]>("ingredients")
        .select("id, name, kind, article")
        .is("archived_at", null)
        .order("name", { ascending: true }),
    );
    return rows;
  } catch {
    return null;
  }
}

export type CertificateInput = {
  /** Нет — новая запись. */
  id?: string | null;
  counterpartyId: string;
  kind: string;
  number?: string | null;
  product?: string | null;
  validFrom?: string | null;
  validUntil?: string | null;
  fileId?: string | null;
  note?: string | null;
  /** Позиции номенклатуры; не передано — привязки не меняются. */
  ingredientIds?: string[];
};

const text = (value: unknown, max: number): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed ? trimmed.slice(0, max) : null;
};
const date = (value: unknown): string | null | "invalid" => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !ISO_DATE.test(value)) return "invalid";
  // «2026-02-31» Date.parse принимает — сверяем с разбором обратно.
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : "invalid";
};

export async function saveCertificate(input: CertificateInput): Promise<{ error: string | null }> {
  try {
    if (!isCertificateKind(input.kind)) return { error: "Выберите вид документа" };
    const validFrom = date(input.validFrom);
    const validUntil = date(input.validUntil);
    if (validFrom === "invalid" || validUntil === "invalid") return { error: "Проверьте даты" };
    if (validFrom && validUntil && validFrom > validUntil) {
      return { error: "Дата начала позже даты окончания" };
    }

    const [user, accountId, client] = await Promise.all([getCachedUser(), getCachedActiveAccountId(), createClient()]);
    if (!user || !accountId) return { error: "Не авторизован" };
    const supabase = asLooseDb(client);

    // Скан — только один из документов этого же контрагента.
    const fileId = input.fileId || null;
    if (fileId) {
      // Через SECURITY DEFINER: проверка не зависит от права смотреть вложения.
      const { data: linked } = await (
        client.rpc as unknown as (
          fn: string,
          args: Record<string, unknown>,
        ) => Promise<{ data: boolean | null }>
      )("counterparty_file_linked", { p_file_id: fileId, p_counterparty_id: input.counterpartyId });
      if (!linked) return { error: "Файл не найден среди документов контрагента" };
    }

    const values = {
      kind: input.kind,
      number: text(input.number, 100),
      // Свободный текст из старых записей не трогаем, пока его не прислали.
      ...(input.product !== undefined ? { product: text(input.product, 500) } : {}),
      valid_from: validFrom,
      valid_until: validUntil,
      file_id: fileId,
      note: text(input.note, 2000),
    };

    let id = input.id ?? null;
    let previous: CertificateRow | null = null;
    if (id) {
      const { data: before } = await supabase
        .from<CertificateRow>("counterparty_certificates")
        .select("id, account_id, counterparty_id, kind, number, product, valid_from, valid_until, file_id, note")
        .eq("id", id)
        .eq("counterparty_id", input.counterpartyId)
        .maybeSingle();
      if (!before) return { error: "Запись не найдена. Обновите страницу" };
      previous = before;
      const { data: changed, error } = await supabase
        .from<{ id: string }[]>("counterparty_certificates")
        .update({ ...values, updated_at: new Date().toISOString(), updated_by: user.id })
        .eq("id", id)
        .select("id");
      if (error) return { error: errorText(error, "Не удалось сохранить") };
      if (!changed?.length) return { error: NO_ROW };
    } else {
      const { data: created, error } = await supabase
        .from<{ id: string }>("counterparty_certificates")
        .insert({ ...values, account_id: accountId, counterparty_id: input.counterpartyId, created_by: user.id })
        .select("id")
        .single();
      if (error || !created) return { error: errorText(error, "Не удалось сохранить") };
      id = created.id;
    }

    let itemsChange: { old: string | null; new: string | null } | null = null;
    if (input.ingredientIds && id) {
      const wanted = [...new Set(input.ingredientIds.filter((v) => typeof v === "string" && v))].slice(0, 200);
      const { data: existing, error: existingError } = await supabase
        .from<{ ingredient_id: string }[]>("counterparty_certificate_items")
        .select("ingredient_id")
        .eq("certificate_id", id);
      if (existingError) return { error: errorText(existingError, "Не удалось сохранить товары") };
      const have = new Set((existing ?? []).map((r) => r.ingredient_id));
      const toAdd = wanted.filter((v) => !have.has(v));
      const toRemove = [...have].filter((v) => !wanted.includes(v));
      if (toRemove.length) {
        const { error: removeError } = await supabase
          .from("counterparty_certificate_items")
          .delete()
          .eq("certificate_id", id)
          .in("ingredient_id", toRemove);
        if (removeError) return { error: errorText(removeError, "Не удалось сохранить товары") };
      }
      if (toAdd.length) {
        const { error: addError } = await supabase
          .from("counterparty_certificate_items")
          .insert(toAdd.map((ingredient_id) => ({ account_id: accountId, certificate_id: id, ingredient_id })));
        if (addError) return { error: errorText(addError, "Не удалось сохранить товары") };
      }
      if (toAdd.length || toRemove.length) {
        const ids = [...toAdd, ...toRemove];
        const { data: names } = await supabase
          .from<{ id: string; name: string }[]>("ingredients")
          .select("id, name")
          .in("id", ids);
        const nameOf = (v: string) => names?.find((n) => n.id === v)?.name ?? "позиция";
        itemsChange = {
          old: toRemove.length ? toRemove.map(nameOf).join(", ") : null,
          new: toAdd.length ? toAdd.map(nameOf).join(", ") : null,
        };
      }
    }

    const changes: { field: string; old: string | null; new: string | null }[] = previous
      ? (
          [
            ["kind", previous.kind, values.kind],
            ["number", previous.number, values.number],
            ["product", previous.product, "product" in values ? values.product ?? null : previous.product],
            ["valid_from", previous.valid_from, values.valid_from],
            ["valid_until", previous.valid_until, values.valid_until],
            ["note", previous.note, values.note],
          ] as const
        )
          .filter(([, before, after]) => (before ?? null) !== (after ?? null))
          .map(([field, before, after]) => ({
            field: field === "kind" ? "certificate_kind" : field,
            old: field === "kind" && before ? certificateKindLabel(before) : before,
            new: field === "kind" && after ? certificateKindLabel(after) : after,
          }))
      : [];
    if (previous && previous.file_id !== values.file_id) {
      const ids = [previous.file_id, values.file_id].filter((v): v is string => Boolean(v));
      const { data: files } = ids.length
        ? await supabase.from<{ id: string; name: string }[]>("account_files").select("id, name").in("id", ids)
        : { data: [] as { id: string; name: string }[] };
      const fileName = (fileId: string | null) =>
        fileId ? (files ?? []).find((f) => f.id === fileId)?.name ?? "файл" : null;
      changes.push({ field: "scan", old: fileName(previous.file_id), new: fileName(values.file_id) });
    }
    if (previous && itemsChange) changes.push({ field: "items", ...itemsChange });
    if (!previous || changes.length > 0) {
      await writeAuditEvent({
        accountId,
        userId: user.id,
        actionCode: previous ? "finance.counterparty_certificate.updated" : "finance.counterparty_certificate.created",
        entityType: "counterparty",
        entityId: input.counterpartyId,
        details: {
          name: journalName(values.kind, values.number),
          certificate_id: id,
          valid_until: values.valid_until,
          ...(previous ? { changes } : {}),
        },
      });
    }

    revalidatePath(`/finance/counterparties/${input.counterpartyId}`);
    revalidatePath("/finance/counterparties");
    return { error: null };
  } catch (error) {
    return { error: errorText(error, "Не удалось сохранить") };
  }
}

export async function deleteCertificate(id: string): Promise<{ error: string | null }> {
  try {
    const [user, accountId, client] = await Promise.all([getCachedUser(), getCachedActiveAccountId(), createClient()]);
    if (!user || !accountId) return { error: "Не авторизован" };
    const supabase = asLooseDb(client);
    const { data: deleted, error } = await supabase
      .from<CertificateRow[]>("counterparty_certificates")
      .delete()
      .eq("id", id)
      .select("id, account_id, counterparty_id, kind, number, product, valid_from, valid_until, file_id, note");
    if (error) return { error: errorText(error, "Не удалось удалить") };
    const row = deleted?.[0];
    if (!row) return { error: NO_ROW };
    await writeAuditEvent({
      accountId,
      userId: user.id,
      actionCode: "finance.counterparty_certificate.deleted",
      entityType: "counterparty",
      entityId: row.counterparty_id,
      details: { name: journalName(row.kind, row.number), certificate_id: row.id },
    });
    revalidatePath(`/finance/counterparties/${row.counterparty_id}`);
    revalidatePath("/finance/counterparties");
    return { error: null };
  } catch (error) {
    return { error: errorText(error, "Не удалось удалить") };
  }
}

/**
 * Сколько сертификатов живых контрагентов истекают в ближайшие 30 дней или
 * уже просрочены — цифра у пункта «Контрагенты». 0 при любой ошибке и без
 * права (RLS не отдаст строки).
 */
export async function countCertificateAlerts(): Promise<number> {
  try {
    const supabase = asLooseDb(await createClient());
    const today = await todayIso();
    const limit = new Date(Date.parse(`${today}T00:00:00Z`) + CERTIFICATE_ALERT_DAYS * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const { count } = await supabase
      .from("counterparty_certificates")
      .select("id, counterparty:counterparties!counterparty_certificates_counterparty_fkey!inner(deleted_at)", {
        count: "exact",
        head: true,
      })
      .is("counterparty.deleted_at", null)
      .lte("valid_until", limit);
    return count ?? 0;
  } catch {
    return 0;
  }
}
