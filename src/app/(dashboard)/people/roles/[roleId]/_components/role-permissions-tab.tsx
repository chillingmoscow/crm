"use client";

import { useMemo, useState, useTransition, type Dispatch, type SetStateAction } from "react";
import { ChevronDown, Search, Shield } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ExpandPanel } from "@/components/shared/overview-toggle";
import { useConfirm } from "@/components/shared/confirm-dialog";
import { unwrapAction } from "@/lib/actions/result";
import { cn } from "@/lib/utils";
import { pluralRu } from "@/lib/format/plural";
import { applyRoleTemplate, getRolePermissionStates, setRolePermissions } from "../../actions";
import {
  OTHER_GROUP_LABEL,
  PERMISSION_GROUPS,
  codeOrder,
  fallbackSubsection,
  subsectionCodes,
  type PermissionSubsectionDef,
} from "./permission-modules";
import { PERMISSION_TEMPLATES, findTemplate, templateCodes, templateDiff, type TemplateId } from "./permission-templates";
import { PermissionRow } from "./permission-section";
import { PermissionDetailsDrawer } from "./permission-sheet";

type Permission = {
  id: string;
  code: string;
  description: string;
  module: string;
};
type RolePermission = { role_id: string; permission_id: string; granted: boolean };

type ResolvedSub = { def: PermissionSubsectionDef; perms: Permission[] };
type ResolvedGroup = { id: string; label: string; icon: PermissionSubsectionDef["icon"]; subs: ResolvedSub[] };

const NO_TEMPLATE = "__none__";

/**
 * Вкладка «Права доступа» карточки должности (вариант А): полоса шаблона,
 * карточки разделов в порядке меню, в каждой — строки подразделов с уровнем.
 * Отдельные права — в боковой панели. Изменения сохраняются сразу, с откатом
 * при ошибке.
 *
 * Состояние прав и шаблона живёт в карточке: Radix размонтирует неактивную
 * вкладку, и локальное состояние здесь потерялось бы.
 */
export function RolePermissionsTab({
  roleId,
  permissions,
  rolePermissions,
  onRolePermissionsChange,
  permissionTemplate,
  onPermissionTemplateChange,
  readOnly,
}: {
  roleId: string;
  permissions: Permission[];
  rolePermissions: RolePermission[];
  onRolePermissionsChange: Dispatch<SetStateAction<RolePermission[]>>;
  permissionTemplate: string | null;
  onPermissionTemplateChange: (template: string | null) => void;
  readOnly: boolean;
}) {
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [details, setDetails] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const { confirm, dialog } = useConfirm();

  const grantedIds = useMemo(
    () => new Set(rolePermissions.filter((rp) => rp.role_id === roleId && rp.granted).map((rp) => rp.permission_id)),
    [rolePermissions, roleId],
  );
  const isGranted = (permId: string) => grantedIds.has(permId);

  const groups = useMemo<ResolvedGroup[]>(() => {
    const byCode = new Map(permissions.map((p) => [p.code, p]));
    const used = new Set<string>();
    const resolve = (def: PermissionSubsectionDef): ResolvedSub => {
      const order = codeOrder(def);
      const perms = [...subsectionCodes(def)]
        .map((c) => byCode.get(c))
        .filter((p): p is Permission => !!p)
        .sort((a, b) => (order.get(a.code) ?? 0) - (order.get(b.code) ?? 0));
      perms.forEach((p) => used.add(p.code));
      return { def, perms };
    };
    const result: ResolvedGroup[] = PERMISSION_GROUPS.map((g) => ({
      id: g.id,
      label: g.label,
      icon: g.icon,
      // Подраздел без прав в БД скрыт (станция до вливания её миграции), подсказка — нет.
      subs: g.subsections.map(resolve).filter((s) => s.perms.length > 0 || s.def.levels.length === 0),
    }));
    // Право из новой миграции, ещё не разложенное по подразделам, — не теряем.
    const rest = new Map<string, Permission[]>();
    for (const p of permissions) {
      if (used.has(p.code)) continue;
      rest.set(p.module, [...(rest.get(p.module) ?? []), p]);
    }
    if (rest.size > 0) {
      result.push({
        id: "other",
        label: OTHER_GROUP_LABEL,
        icon: Shield,
        subs: [...rest.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([m, list]) => ({ def: fallbackSubsection(m, list.map((p) => p.code)), perms: list })),
      });
    }
    return result.filter((g) => g.subs.some((s) => s.perms.length > 0));
  }, [permissions]);

  const q = query.trim().toLocaleLowerCase("ru");
  const searching = q.length > 0;
  const visibleGroups = useMemo(() => {
    if (!searching) return groups;
    const has = (text: string) => text.toLocaleLowerCase("ru").includes(q);
    return groups
      .map((g) => ({
        ...g,
        subs: g.subs.filter((s) => has(g.label) || has(s.def.label) || s.perms.some((p) => has(p.description))),
      }))
      .filter((g) => g.subs.length > 0);
  }, [groups, q, searching]);

  const allCodes = useMemo(() => new Set(permissions.map((p) => p.code)), [permissions]);
  const grantedCodes = useMemo(
    () => new Set(permissions.filter((p) => grantedIds.has(p.id)).map((p) => p.code)),
    [permissions, grantedIds],
  );
  const template = findTemplate(permissionTemplate);
  const diff = template ? templateDiff(template.id, grantedCodes, allCodes) : [];

  // ── Запись ───────────────────────────────────────────────────

  function applyLocal(changes: { permissionId: string; granted: boolean }[]) {
    if (changes.length === 0) return;
    const next = new Map(changes.map((c) => [c.permissionId, c.granted]));
    onRolePermissionsChange((prev) => {
      const seen = new Set<string>();
      const updated = prev.map((rp) => {
        if (rp.role_id !== roleId || !next.has(rp.permission_id)) return rp;
        seen.add(rp.permission_id);
        return { ...rp, granted: next.get(rp.permission_id)! };
      });
      for (const [permission_id, granted] of next) {
        if (!seen.has(permission_id)) updated.push({ role_id: roleId, permission_id, granted });
      }
      return updated;
    });
  }

  async function reloadFromDb(message: string) {
    const fresh = await getRolePermissionStates(roleId).catch(() => null);
    if (fresh?.data) {
      onRolePermissionsChange(fresh.data);
      toast.error(`${message}. Показано то, что сохранено сейчас`);
      return true;
    }
    return false;
  }

  function commit(changes: { permissionId: string; granted: boolean }[]) {
    if (readOnly || changes.length === 0) return;
    applyLocal(changes);
    const rollback = (ids: Set<string>) =>
      applyLocal(
        changes.filter((c) => ids.has(c.permissionId)).map((c) => ({ permissionId: c.permissionId, granted: !c.granted })),
      );
    startTransition(async () => {
      try {
        const result = await setRolePermissions(roleId, changes);
        if (result.failed.length > 0) {
          rollback(new Set(result.failed));
          toast.error(
            changes.length === 1
              ? (result.error ?? "Не удалось изменить право")
              : `Не удалось изменить ${result.failed.length} из ${changes.length} прав`,
          );
        }
      } catch {
        // Запрос оборвался: часть прав могла записаться. Берём состояние из БД,
        // а не откатываем вслепую.
        if (!(await reloadFromDb("Не удалось сохранить права"))) {
          rollback(new Set(changes.map((c) => c.permissionId)));
          toast.error("Не удалось сохранить права. Обновите страницу, чтобы увидеть сохранённое");
        }
      }
    });
  }

  function applyCodes(perms: Permission[], codes: ReadonlySet<string>) {
    commit(
      perms
        .filter((p) => codes.has(p.code) !== isGranted(p.id))
        .map((p) => ({ permissionId: p.id, granted: codes.has(p.code) })),
    );
  }

  function toggle(permId: string) {
    commit([{ permissionId: permId, granted: !isGranted(permId) }]);
  }

  async function chooseTemplate(id: TemplateId | null) {
    if (readOnly) return;
    if (id) {
      const t = findTemplate(id)!;
      // Шаблон снимает право менять должности — у своей должности его потом вернёт только владелец.
      const dropsRoleAdmin =
        grantedCodes.has("people.manage_roles") && !templateCodes(t.id, allCodes).has("people.manage_roles");
      const ok = await confirm({
        title: `Применить шаблон «${t.label}»?`,
        description: dropsRoleAdmin
          ? "Права должности заменятся правами шаблона, и должность потеряет право менять права должностей. Если это ваша должность, вернуть его сможет только владелец."
          : "Права должности заменятся правами шаблона. Отдельные настройки, сделанные вручную, пропадут.",
        confirmLabel: "Применить шаблон",
        tone: dropsRoleAdmin ? "destructive" : "warning",
      });
      if (!ok) return;
    }
    startTransition(async () => {
      try {
        unwrapAction(await applyRoleTemplate(roleId, id));
        onPermissionTemplateChange(id);
        const fresh = await getRolePermissionStates(roleId);
        if (fresh.data) onRolePermissionsChange(fresh.data);
        if (id) toast.success(`Права выставлены по шаблону «${findTemplate(id)!.label}»`);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Не удалось применить шаблон";
        if (!(await reloadFromDb(message))) toast.error(message);
      }
    });
  }

  // ── Render ───────────────────────────────────────────────────

  const detailsSub = details ? groups.flatMap((g) => g.subs).find((s) => s.def.id === details) ?? null : null;

  return (
    <div className="flex flex-col gap-5">
      {readOnly && (
        <p className="rounded-lg bg-muted px-4 py-3 text-sm text-muted-foreground">
          Системная должность: права нельзя изменить
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3 rounded-[14px] bg-muted/60 px-4 py-3">
        <span className="text-[13px] text-muted-foreground">Шаблон</span>
        <Select
          value={template?.id ?? NO_TEMPLATE}
          disabled={readOnly || isPending}
          onValueChange={(v) => void chooseTemplate(v === NO_TEMPLATE ? null : (v as TemplateId))}
        >
          <SelectTrigger className="h-9 w-auto min-w-44 bg-background" aria-label="Шаблон прав">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_TEMPLATE}>Не выбран</SelectItem>
            {PERMISSION_TEMPLATES.map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {template && diff.length > 0 ? (
          <>
            <span className="rounded-md bg-amber-500/10 px-2 py-0.5 text-xs text-amber-700 dark:text-amber-400">
              изменён: {diff.length} {pluralRu(diff.length, "подраздел", "подраздела", "подразделов")}
            </span>
            {!readOnly ? (
              <Button
                variant="link"
                size="sm"
                className="h-auto px-0"
                disabled={isPending}
                onClick={() => void chooseTemplate(template.id)}
              >
                Вернуть как в шаблоне
              </Button>
            ) : null}
          </>
        ) : null}
        {template && diff.length === 0 ? (
          <span className="text-[13px] text-muted-foreground">{template.description}</span>
        ) : null}
        <div className="relative ml-auto w-full sm:w-[240px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Найти право…"
            aria-label="Найти право"
            className="h-9 bg-background pl-9"
          />
        </div>
      </div>

      {visibleGroups.length === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          По запросу «{query.trim()}» ничего не найдено
        </div>
      ) : null}

      {visibleGroups.map((group) => {
        const withLevels = group.subs.filter((s) => s.def.levels.length > 0 && s.perms.length > 0);
        const opened = withLevels.filter((s) => s.def.floor || s.perms.some((p) => isGranted(p.id))).length;
        const open = searching || !(collapsed[group.id] ?? opened === 0);
        const GroupIcon = group.icon;
        return (
          <section key={group.id} className="rounded-[14px] border bg-card">
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setCollapsed((c) => ({ ...c, [group.id]: open }))}
              className="flex w-full items-center gap-3 rounded-[14px] px-5 py-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/30"
            >
              <GroupIcon aria-hidden className="size-[18px] shrink-0 text-muted-foreground" />
              <h2 className="min-w-0 flex-1 text-base font-semibold leading-tight">{group.label}</h2>
              <span className="text-[13px] text-muted-foreground">
                {opened === 0 ? "Нет доступа" : `${opened} из ${withLevels.length} открыты`}
              </span>
              <ChevronDown className={cn("motion-chevron size-4 text-muted-foreground", !open && "-rotate-90")} />
            </button>
            <ExpandPanel open={open}>
              <div className="divide-y px-5 pb-5">
                {group.subs.map(({ def, perms }) => (
                  <PermissionRow
                    key={def.id}
                    def={def}
                    perms={perms}
                    isGranted={isGranted}
                    readOnly={readOnly}
                    busy={isPending}
                    onApplyCodes={(codes) => applyCodes(perms, codes)}
                    onOpenDetails={() => setDetails(def.id)}
                  />
                ))}
              </div>
            </ExpandPanel>
          </section>
        );
      })}

      <PermissionDetailsDrawer
        def={detailsSub?.def ?? null}
        perms={detailsSub?.perms ?? []}
        isGranted={isGranted}
        readOnly={readOnly}
        onToggle={toggle}
        onClose={() => setDetails(null)}
      />
      {dialog}
    </div>
  );
}

