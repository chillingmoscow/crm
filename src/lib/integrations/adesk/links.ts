import "server-only";
import { z } from "zod";
import { ownerScope } from "@/lib/integrations/banks/data";
import { checked } from "@/lib/integrations/settings";
import { accountType, groupChoices, legalForm, propose, type AdeskItem, type Choice, type LinkKind, type OurItem, type Proposal, type Reason } from "./mapping";

type Raw = {
  version: number; waiting: number; unused: number;
  rows: (AdeskItem & { kind: LinkKind; kpp: string | null; legal_name: string | null; data: Record<string, unknown>; linked: boolean; target: string | null })[];
  ours: (Omit<OurItem, "linked"> & { kind: LinkKind; live: boolean })[];
};
type Scope = NonNullable<Awaited<ReturnType<typeof ownerScope>>>;

/** `choice` null — подходят несколько, выбирает человек. `note` — чем отличить: валюта и номер счёта, вид статьи, ИНН. */
export type MappingRow = AdeskItem & { kind: LinkKind; linked: boolean; choice: Choice | null; reason: Reason | null; note: string };
export type MappingOption = { kind: LinkKind; id: string; name: string; group: string; inn: string | null; live: boolean; free: boolean };
export type MappingData = { version: number; waiting: number; unused: number; rows: MappingRow[]; ours: MappingOption[] };

const read = async (s: Scope) => checked(await s.db.rpc("adesk_links_read", { p_account: s.accountId })) as Raw | null;
const of = <T extends { kind: LinkKind }>(list: T[], kind: LinkKind) => list.filter((x) => x.kind === kind);

function note(r: Raw["rows"][number]): string {
  if (r.kind === "category") return r.group === "income" ? "Доход" : r.group === "expense" ? "Расход" : "";
  if (r.kind === "contractor") return r.inn ? `ИНН ${r.inn}` : r.linked && r.data.unread ? "ИНН не прочитан" : "";
  const number = typeof r.data.number === "string" ? r.data.number.replace(/\D/g, "").slice(-4) : "";
  return [r.group, number && `счёт\u00a0•${number}`, r.data.closed && "закрыт в Adesk"].filter(Boolean).join(", ");
}

/** null — не владелец или копия не включена. */
export async function readMapping(): Promise<MappingData | null> {
  const s = await ownerScope();
  const raw = s && (await read(s));
  if (!raw) return null;
  const rows = (["account", "category", "contractor"] as const).flatMap((kind) => {
    const all = of(raw.rows, kind);
    const linked = new Map<string, typeof all>();
    for (const r of all) if (r.target) linked.set(r.target, [...(linked.get(r.target) ?? []), r]);
    const reason = (r: (typeof all)[number], p: Proposal): Reason => (!p.choice ? p.reason : r.data.stale ? "stale" : r.data.unread ? "unread" : p.reason);
    const proposals = propose[kind](all.filter((r) => !r.linked), of(raw.ours, kind).filter((o) => o.live).map((o) => ({ ...o, linked: linked.get(o.id) })));
    return all.map((r): MappingRow => {
      const p = proposals.get(r.adesk_id);
      return {
        kind, adesk_id: r.adesk_id, name: r.name, group: r.group, inn: r.inn, operations: r.operations, last_date: r.last_date, linked: r.linked, note: note(r),
        choice: r.linked ? (r.target ? `id:${r.target}` : "none") : p!.choice, reason: p ? reason(r, p) : null,
      };
    });
  });
  return {
    version: raw.version, waiting: raw.waiting, unused: raw.unused, rows,
    // ИНН нашего без ИНН виден по записям Adesk, которые с ним уже связаны.
    ours: raw.ours.map((o) => ({ kind: o.kind, id: o.id, name: o.name, group: o.group, inn: o.inn ?? (o.kind === "contractor" ? raw.rows.find((r) => r.target === o.id && r.inn)?.inn ?? null : null), live: o.live, free: o.kind !== "account" || o.adesk_id === null })),
  };
}

export const saveMappingSchema = z.object({
  version: z.number().int().min(0),
  kind: z.enum(["account", "category", "contractor"]),
  rows: z.array(z.object({
    adesk_id: z.number().int().positive(),
    choice: z.string().regex(/^(none|new:\d+|id:[0-9a-f-]{36})$/),
  })).min(1, "Нечего сохранять").max(5000),
});
export type SaveMapping = { version: number; kind: LinkKind; rows: { adesk_id: number; choice: Choice }[] };

/** Имя и реквизиты новой записи берём из своей копии, а не из браузера. Проверки — в базе, одной транзакцией. */
export async function saveMapping(s: Scope, input: SaveMapping): Promise<{ linked: number; created: number }> {
  const raw = await read(s);
  if (!raw) throw new Error("Копия Adesk не включена");
  const known = new Map(of(raw.rows, input.kind).map((r) => [r.adesk_id, r]));
  const items = groupChoices(input.rows).map(({ adesk_ids, choice }) => {
    if (choice === "none") return { adesk_ids, none: true };
    if (choice.startsWith("id:")) return { adesk_ids, target: choice.slice(3) };
    const leader = known.get(Number(choice.slice(4)));
    // Главная запись ушла к другому выбору — её повторы сами по себе новую запись не создают.
    if (!leader || !adesk_ids.includes(leader.adesk_id)) throw new Error(`Для повторов «${leader?.name ?? "записи Adesk"}» выберите другую запись: сама она больше не создаётся`);
    if (input.kind === "account") return { adesk_ids, create: { type: accountType(leader.data), number: leader.data.number } };
    if (input.kind === "category") return { adesk_ids, create: { name: leader.name } };
    // Реквизиты — у той записи группы, где они есть: имя могли выбрать у записи без ИНН.
    const source = [leader, ...adesk_ids.map((id) => known.get(id))].find((r) => r?.inn) ?? leader;
    return { adesk_ids, create: { name: leader.name, legal_form: legalForm(leader.name, source.legal_name), inn: source.inn, kpp: source.kpp } };
  });
  return checked(await s.db.rpc("adesk_links_save", { p_account: s.accountId, p_user: s.user.id, p_version: input.version, p_kind: input.kind, p_items: items })) as { linked: number; created: number };
}
