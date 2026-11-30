"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { EditDrawer } from "@/components/ui/edit-drawer";
import { cn } from "@/lib/utils";
import { LEVEL_LABELS, type PermissionSubsectionDef } from "./permission-modules";
import { subsectionState, type SectionPermission } from "./permission-section";

/**
 * Боковая панель «Настроить вручную»: отдельные права подраздела с галочками,
 * сгруппированные по уровням (у каждого уровня — права, которые он добавляет).
 * Права подраздела, которых нет в уровнях, — в «Прочем».
 */
export function PermissionDetailsDrawer({
  def,
  perms,
  isGranted,
  readOnly,
  onToggle,
  onClose,
}: {
  def: PermissionSubsectionDef | null;
  perms: SectionPermission[];
  isGranted: (permId: string) => boolean;
  readOnly: boolean;
  onToggle: (permId: string) => void;
  onClose: () => void;
}) {
  const open = def !== null;
  const byCode = new Map(perms.map((p) => [p.code, p]));
  const groups: { title: string; perms: SectionPermission[] }[] = [];
  const placed = new Set<string>();
  let current = "none";
  if (def) {
    let prev = new Set<string>();
    for (const level of def.levels) {
      const added = level.codes.filter((c) => !prev.has(c) && byCode.has(c));
      prev = new Set(level.codes);
      if (added.length === 0) continue;
      added.forEach((c) => placed.add(c));
      groups.push({ title: level.label, perms: added.map((c) => byCode.get(c)!) });
    }
    const rest = perms.filter((p) => !placed.has(p.code));
    if (rest.length) groups.push({ title: "Прочее", perms: rest });
    current = subsectionState(def, perms, isGranted).current;
  }

  return (
    <EditDrawer
      open={open}
      onOpenChange={(next) => (next ? null : onClose())}
      title={def?.label ?? ""}
      description={def ? `Уровень: ${LEVEL_LABELS[current as keyof typeof LEVEL_LABELS]}` : undefined}
    >
      <div className="flex flex-col gap-5">
        {groups.map((g) => (
          <section key={g.title} className="flex flex-col gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">{g.title}</h3>
            <div className="rounded-[10px] border">
              {g.perms.map((perm) => (
                <div key={perm.id} className="flex items-start gap-3 border-b px-4 py-3 last:border-b-0">
                  <Checkbox
                    id={`perm-${perm.id}`}
                    className="mt-px"
                    checked={isGranted(perm.id)}
                    disabled={readOnly}
                    onCheckedChange={() => onToggle(perm.id)}
                  />
                  <label
                    htmlFor={`perm-${perm.id}`}
                    className={cn(
                      "select-none text-[13px] leading-snug",
                      readOnly ? "cursor-default text-muted-foreground" : "cursor-pointer text-foreground",
                    )}
                  >
                    {perm.description}
                  </label>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </EditDrawer>
  );
}
