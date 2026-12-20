"use client";

import { useRef, useState, useTransition } from "react";
import { CSS } from "@dnd-kit/utilities";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { GripVertical } from "lucide-react";
import { toast } from "sonner";

import { unwrapAction } from "@/lib/actions/result";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ProfileSection } from "@/components/shared/profile-section";
import { HOME_BLOCK_META, type HomeBlock, type HomeBlockSetting } from "@/lib/workstation/home-blocks";
import { cn } from "@/lib/utils";
import { loadCheckInSound, loadStationHome, saveCheckInSound, saveStationHome } from "../workstation-actions";

const SAVE_FAILED = "Не удалось сохранить главный экран";

const titleOf = (block: HomeBlock | string) => HOME_BLOCK_META[block as HomeBlock]?.title ?? "";

/**
 * «Главный экран станции»: какие блоки видит администратор смены после входа и в каком
 * порядке. Сохраняется сразу после переключения или перетаскивания — список целиком.
 */
export function StationHomeSettings({
  venueId,
  initialBlocks,
}: {
  venueId: string;
  /** null — настройка не загрузилась. */
  initialBlocks: HomeBlockSetting[] | null;
}) {
  const [blocks, setBlocks] = useState<HomeBlockSetting[] | null>(initialBlocks);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, startLoad] = useTransition();

  // Сохранения идут по одному: пока одно в пути, следующие изменения копятся и уходят
  // одним списком после ответа. Ошибка откатывает экран к последнему сохранённому.
  const latestRef = useRef<HomeBlockSetting[] | null>(initialBlocks);
  const confirmedRef = useRef<HomeBlockSetting[] | null>(initialBlocks);
  const inFlightRef = useRef(false);
  const queuedRef = useRef(false);

  const rollback = (message: string) => {
    queuedRef.current = false;
    latestRef.current = confirmedRef.current;
    setBlocks(confirmedRef.current);
    toast.error(message);
  };

  const flush = () => {
    const sending = latestRef.current;
    if (!sending) return;
    if (inFlightRef.current) {
      queuedRef.current = true;
      return;
    }
    inFlightRef.current = true;
    queuedRef.current = false;
    void (async () => {
      let saved: HomeBlockSetting[];
      try {
        saved = unwrapAction(await saveStationHome(venueId, sending));
      } catch (e) {
        inFlightRef.current = false;
        // Текст отказа уже русский (actionResult); сбой сети — общий текст.
        return rollback(e instanceof Error && /[а-яё]/i.test(e.message) ? e.message : SAVE_FAILED);
      }
      inFlightRef.current = false;
      confirmedRef.current = saved;
      if (queuedRef.current) return flush();
      latestRef.current = saved;
      setBlocks(saved);
    })();
  };

  const apply = (next: HomeBlockSetting[]) => {
    latestRef.current = next;
    setBlocks(next);
    flush();
  };

  const reload = () => {
    setLoadError(null);
    startLoad(async () => {
      try {
        const loaded = unwrapAction(await loadStationHome(venueId));
        latestRef.current = loaded;
        confirmedRef.current = loaded;
        setBlocks(loaded);
      } catch (e) {
        setLoadError(e instanceof Error ? e.message : "Не удалось загрузить главный экран");
      }
    });
  };

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const current = latestRef.current;
    if (!current || !over || active.id === over.id) return;
    const from = current.findIndex((b) => b.block === active.id);
    const to = current.findIndex((b) => b.block === over.id);
    if (from < 0 || to < 0) return;
    apply(arrayMove(current, from, to));
  };

  const toggle = (block: HomeBlock, enabled: boolean) => {
    const current = latestRef.current;
    if (!current) return;
    apply(current.map((b) => (b.block === block ? { ...b, enabled } : b)));
  };

  const position = (id: string | number) =>
    (latestRef.current?.findIndex((b) => b.block === id) ?? -1) + 1;
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Блок «${titleOf(String(active.id))}» взят, место ${position(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over ? `Блок «${titleOf(String(active.id))}» над местом ${position(over.id)}.` : undefined,
    onDragEnd: ({ active, over }) =>
      over ? `Блок «${titleOf(String(active.id))}» поставлен на место ${position(over.id)}.` : undefined,
    onDragCancel: ({ active }) => `Перемещение блока «${titleOf(String(active.id))}» отменено.`,
  };

  return (
    <ProfileSection
      title="Главный экран станции"
      description="Что видит администратор смены сразу после входа. Одинаково на всех станциях заведения. Перетащите, чтобы поменять порядок."
    >
      {blocks === null ? (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p className="text-[13px] text-destructive">{loadError ?? "Не удалось загрузить главный экран"}</p>
          <Button variant="outline" size="sm" disabled={loading} onClick={reload}>
            {loading ? "Загружаем…" : "Повторить"}
          </Button>
        </div>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={onDragEnd}
          accessibility={{
            announcements,
            screenReaderInstructions: {
              draggable:
                "Чтобы переставить блок, нажмите пробел, выберите место стрелками вверх и вниз и нажмите пробел ещё раз. Escape — отмена.",
            },
          }}
        >
          <SortableContext items={blocks.map((b) => b.block)} strategy={verticalListSortingStrategy}>
            <ul className="flex flex-col gap-2">
              {blocks.map((b) => (
                <BlockRow key={b.block} setting={b} onToggle={(enabled) => toggle(b.block, enabled)} />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      )}
    </ProfileSection>
  );
}

function BlockRow({ setting, onToggle }: { setting: HomeBlockSetting; onToggle: (enabled: boolean) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: setting.block });
  const meta = HOME_BLOCK_META[setting.block];
  const switchId = `station-home-${setting.block}`;

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        "flex items-center gap-3 rounded-[10px] border bg-card py-2.5 pl-1.5 pr-3",
        isDragging && "relative z-10 shadow-md",
      )}
    >
      <button
        type="button"
        className="flex size-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground/70 hover:bg-muted hover:text-foreground active:cursor-grabbing"
        aria-label={`Переместить блок «${meta.title}»`}
        {...attributes}
        {...listeners}
      >
        <GripVertical className="size-4" />
      </button>
      <label htmlFor={switchId} className={cn("min-w-0 flex-1 cursor-pointer", !setting.enabled && "opacity-60")}>
        <span className="block text-sm font-medium">{meta.title}</span>
        <span className="block text-[13px] text-muted-foreground">{meta.description}</span>
      </label>
      <Switch id={switchId} checked={setting.enabled} onCheckedChange={onToggle} />
    </li>
  );
}

/**
 * «Звук при отметке прихода»: короткий звук на станциях заведения, когда сотрудник
 * отметился ПИНом. Сохраняется сразу; пока сохранение в пути, переключатель ждёт,
 * ошибка возвращает прежнее значение.
 */
export function StationSoundSetting({ venueId, initial }: { venueId: string; initial: boolean | null }) {
  const [on, setOn] = useState<boolean | null>(initial);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const reload = () => {
    setLoadError(null);
    startTransition(async () => {
      try {
        setOn(unwrapAction(await loadCheckInSound(venueId)));
      } catch (e) {
        setLoadError(e instanceof Error ? e.message : "Не удалось загрузить настройку звука");
      }
    });
  };

  const toggle = (next: boolean) => {
    const prev = on;
    setOn(next);
    startTransition(async () => {
      try {
        setOn(unwrapAction(await saveCheckInSound(venueId, next)));
      } catch (e) {
        setOn(prev);
        toast.error(e instanceof Error && /[а-яё]/i.test(e.message) ? e.message : "Не удалось сохранить настройку звука");
      }
    });
  };

  return (
    <ProfileSection title="Отметка прихода" description="Одинаково на всех станциях заведения.">
      {on === null ? (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p className="text-[13px] text-destructive">{loadError ?? "Не удалось загрузить настройку звука"}</p>
          <Button variant="outline" size="sm" disabled={pending} onClick={reload}>
            {pending ? "Загружаем…" : "Повторить"}
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-3 rounded-[10px] border bg-card px-3 py-2.5">
          <label htmlFor="station-check-in-sound" className="min-w-0 flex-1 cursor-pointer">
            <span className="block text-sm font-medium">Звук при отметке прихода</span>
            <span className="block text-[13px] text-muted-foreground">
              Короткий сигнал, когда сотрудник набрал ПИН: вовремя — звонкий, с опозданием — мягкий, без смены — тихий
            </span>
          </label>
          <Switch id="station-check-in-sound" checked={on} disabled={pending} onCheckedChange={toggle} />
        </div>
      )}
    </ProfileSection>
  );
}
