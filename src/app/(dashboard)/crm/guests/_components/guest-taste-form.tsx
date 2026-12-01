"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { OptionSelect } from "@/components/ui/option-select";
import { DrawerSection } from "@/components/ui/drawer-blocks";
import { useConfirm } from "@/components/shared/confirm-dialog";
import { countRu } from "@/lib/format/plural";
import { randomUuid } from "@/lib/hall/uuid";
import { cn } from "@/lib/utils";
import {
  TASTE_IGNORE,
  TASTE_LIMITS,
  TASTE_NONE,
  moveTasteCategory,
  removeTasteCategory,
  setTasteGroupValue,
  tasteCategoryError,
  tasteGroupValue,
  tasteGroupsByParent,
  tasteUnassigned,
  type TasteConfig,
  type TasteGroup,
} from "@/lib/guests/taste";

/**
 * Вкусовые категории гостей — вкладка «Настроек гостей» со своим сохранением (родитель держит
 * черновик и рисует подвал). Категории: добавить, переименовать, удалить, порядок; группы
 * меню Quick Resto — в категорию, «не считать заказом» или без категории.
 */
export function GuestTasteForm({
  config,
  onChange,
  disabled,
}: {
  config: TasteConfig;
  onChange: (next: (c: TasteConfig) => TasteConfig) => void;
  disabled?: boolean;
}) {
  const { confirm, dialog } = useConfirm();
  // Новая категория — поле названия сразу в фокусе.
  const [focusId, setFocusId] = useState<string | null>(null);
  const unassigned = tasteUnassigned(config.groups);
  const used = (id: string) => config.groups.filter((g) => g.categoryId === id).length;
  const sections = tasteGroupsByParent(config.groups);
  const options = config.categories
    .filter((c) => c.name.trim())
    .map((c) => ({ value: c.id, label: c.name.trim() }));
  const tail = [{ options: [{ value: TASTE_IGNORE, label: "Не считать заказом" }, { value: TASTE_NONE, label: "—" }] }];

  async function remove(id: string, name: string) {
    const n = used(id);
    const ok = await confirm({
      title: `Удалить категорию «${name.trim() || "без названия"}»?`,
      description:
        n > 0
          ? `${countRu(n, "группа меню останется", "группы меню останутся", "групп меню останутся")} без категории после сохранения`
          : "Категория удалится после сохранения",
      confirmLabel: "Удалить категорию",
      tone: "destructive",
    });
    if (ok) onChange((c) => removeTasteCategory(c, id));
  }

  return (
    <>
      <DrawerSection
        title="Категории"
        description="По ним в портрете гостя строка «любит …»: категория попадает туда, если позиции из неё были хотя бы в половине визитов гостя с чеком. Порядок как в списке выбора у групп"
      >
        {config.categories.length > 0 && (
          <ul className="space-y-2">
            {config.categories.map((cat, i) => {
              const error = tasteCategoryError(config.categories, i);
              const label = cat.name.trim() || "без названия";
              return (
                <li key={cat.id} className="space-y-1">
                  <div className="flex items-center gap-1">
                    <Input
                      aria-label={`Название категории ${i + 1}`}
                      aria-invalid={!!error}
                      aria-describedby={error ? `taste-cat-error-${cat.id}` : undefined}
                      value={cat.name}
                      maxLength={TASTE_LIMITS.name + 10}
                      disabled={disabled}
                      autoFocus={focusId === cat.id}
                      onChange={(e) => {
                        const name = e.target.value;
                        onChange((c) => ({
                          ...c,
                          categories: c.categories.map((x) => (x.id === cat.id ? { ...x, name } : x)),
                        }));
                      }}
                      className="mr-1 min-w-0 flex-1"
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-9 shrink-0"
                      aria-label={`Поднять «${label}» выше`}
                      data-tip="Выше"
                      disabled={disabled || i === 0}
                      onClick={() => onChange((c) => moveTasteCategory(c, i, -1))}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-9 shrink-0"
                      aria-label={`Опустить «${label}» ниже`}
                      data-tip="Ниже"
                      disabled={disabled || i === config.categories.length - 1}
                      onClick={() => onChange((c) => moveTasteCategory(c, i, 1))}
                    >
                      <ArrowDown />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-9 shrink-0 text-destructive hover:text-destructive"
                      aria-label={`Удалить категорию «${label}»`}
                      data-tip="Удалить"
                      disabled={disabled}
                      onClick={() => void remove(cat.id, cat.name)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                  {error && (
                    <p id={`taste-cat-error-${cat.id}`} className="text-xs text-destructive">
                      {error}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="outline"
            disabled={disabled || config.categories.length >= TASTE_LIMITS.categories}
            onClick={() => {
              const id = randomUuid();
              setFocusId(id);
              onChange((c) => ({ ...c, categories: [...c.categories, { id, name: "" }] }));
            }}
          >
            <Plus className="size-4" />
            Добавить категорию
          </Button>
          {config.categories.length >= TASTE_LIMITS.categories && (
            <span className="text-xs text-muted-foreground">Не больше {TASTE_LIMITS.categories} категорий</span>
          )}
        </div>
      </DrawerSection>
      <DrawerSection
        title="Группы меню"
        description={
          <>
            Группы из номенклатуры Quick Resto. «Не считать заказом»: депозит, перезабивка и
            другие служебные позиции, их нет в «Обычно заказывает» и в последних визитах.
            {config.groups.length > 0 && (
              <>
                {" "}
                <span className={cn(unassigned > 0 && "text-foreground")}>
                  Без категории: {countRu(unassigned, "группа", "группы", "групп")}.
                </span>
              </>
            )}
          </>
        }
      >
        {config.groups.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Групп меню пока нет: они появятся после синхронизации номенклатуры Quick Resto
          </p>
        ) : (
          <div className="space-y-5">
            {sections.map((s) => (
              <div key={s.parent ?? ""} className="space-y-2">
                {s.parent && <p className="text-[13px] font-medium text-muted-foreground">{s.parent}</p>}
                <ul className="space-y-2">
                  {s.groups.map((g) => (
                    <GroupRow
                      key={g.id}
                      group={g}
                      options={options}
                      tail={tail}
                      disabled={disabled}
                      onChange={(value) => onChange((c) => setTasteGroupValue(c, g.id, value))}
                    />
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </DrawerSection>
      {dialog}
    </>
  );
}

function GroupRow({
  group: g,
  options,
  tail,
  disabled,
  onChange,
}: {
  group: TasteGroup;
  options: { value: string; label: string }[];
  tail: { options: { value: string; label: string }[] }[];
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <li className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm">{g.name}</p>
        <p className="text-xs text-muted-foreground">
          {g.dishes > 0 ? countRu(g.dishes, "позиция", "позиции", "позиций") : "позиций сейчас нет"}
        </p>
      </div>
      <OptionSelect
        aria-label={`Категория группы «${g.name}»`}
        value={tasteGroupValue(g)}
        onValueChange={onChange}
        options={options}
        groups={tail}
        disabled={disabled}
        className="w-40 shrink-0 sm:w-[200px]"
      />
    </li>
  );
}
