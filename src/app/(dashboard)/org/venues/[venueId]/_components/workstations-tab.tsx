"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { Copy, Loader2, MonitorSmartphone, Plus } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogHotkeyHint,
  DialogIcon,
  DialogTitle,
} from "@/components/ui/dialog";
import { hotkeyEventFrom, hotkeyFromPopup, isConfirmHotkey } from "@/components/ui/dialog-tone";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useExitValue } from "@/hooks/use-exit-value";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { ProfileSection } from "@/components/shared/profile-section";
import { unwrapAction } from "@/lib/actions/result";
import { formatDayMonthTime } from "@/lib/format/date";
import {
  createWorkstation,
  issueWorkstationCode,
  listWorkstations,
  revokeWorkstation,
} from "../workstation-actions";
import type { WorkstationRow } from "../workstation-read";
import type { HomeBlockSetting } from "@/lib/workstation/home-blocks";
import { StationHomeSettings, StationSoundSetting } from "./station-home-settings";

const STATUS: Record<WorkstationRow["status"], { label: string; tone: StatusTone }> = {
  pending: { label: "Ждёт подключения", tone: "warning" },
  active: { label: "Работает", tone: "success" },
  revoked: { label: "Отозвана", tone: "neutral" },
  blocked: { label: "Заблокирована", tone: "danger" },
};

function blockReason(reason: string | null): string {
  if (reason === "key_reuse") return "ключ использован на двух компьютерах";
  if (reason === "foreign_browser") return "вход станции перенесён в другой браузер";
  return "заблокирована";
}

/** Станция, которая после подтверждения ни разу не выходила на связь. */
function neverReported(s: WorkstationRow): boolean {
  return !s.lastSeenAt;
}

/** «482915» → «482 915». */
function groupCode(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

/** Остаток до срока в виде «14:52»; не меньше нуля. */
function formatLeft(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const sec = total % 60;
  return `${m}:${String(sec).padStart(2, "0")}`;
}

function formatClock(value: string, timezone: string): string {
  return new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: timezone }).format(
    new Date(value),
  );
}

type CodeDialog =
  | { step: "name" }
  /** Код выдаётся станции, у которой он уже был («Новый код»); `error` — выдача не удалась. */
  | { step: "issuing"; stationId: string; name: string; replacing: boolean; error: string | null }
  /** `replacing` — у станции уже есть подключённый компьютер: он отключится, когда новый код введут. */
  | { step: "code"; stationId: string; name: string; replacing: boolean; code: string; expiresAt: string };

export function WorkstationsTab({
  venueId,
  timezone,
  initialStations,
  initialHomeBlocks,
  initialCheckInSound,
}: {
  venueId: string;
  timezone: string;
  /** null — список не загрузился. */
  initialStations: WorkstationRow[] | null;
  /** Блоки главного экрана станций; null — настройка не загрузилась. */
  initialHomeBlocks: HomeBlockSetting[] | null;
  /** «Звук при отметке прихода»; null — настройка не загрузилась. */
  initialCheckInSound: boolean | null;
}) {
  // Список перечитываем серверным действием: адрес карточки пишется вкладкой,
  // и обновление дерева после действия может потеряться.
  const [stations, setStations] = useState<WorkstationRow[] | null>(initialStations);
  const [reloading, startReload] = useTransition();
  const [reloadError, setReloadError] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<WorkstationRow | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [revoking, startRevoke] = useTransition();

  const [dialog, setDialog] = useState<CodeDialog | null>(null);
  // Номер последнего запроса кода: ответ применяется к окну, только если окно
  // его не закрывали и не открывали заново; иначе обновляем лишь список.
  const requestRef = useRef(0);
  const closeDialog = () => {
    requestRef.current += 1;
    setDialog(null);
  };
  // Время для подписи «код действует до…»: по минутам, чтобы истёкший код не висел.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const shown = useExitValue(dialog);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [creating, startCreate] = useTransition();
  // Адрес экрана станции: origin известен только в браузере.
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);

  const when = (value: string | null) => (value ? formatDayMonthTime(value, new Date(), timezone) : null);
  const activeCount = (stations ?? []).filter((s) => s.status === "active").length;

  const reload = () => {
    setReloadError(null);
    startReload(async () => {
      const res = await listWorkstations(venueId);
      if (res.ok) setStations(res.data);
      else setReloadError(res.error);
    });
  };

  const openCreate = () => {
    requestRef.current += 1;
    setName("");
    setNameError(null);
    setDialog({ step: "name" });
  };

  const create = () => {
    if (creating) return;
    setNameError(null);
    const token = ++requestRef.current;
    startCreate(async () => {
      try {
        const res = unwrapAction(await createWorkstation(venueId, name));
        setStations(res.stations);
        if (requestRef.current !== token) return;
        setDialog({
          step: "code",
          stationId: res.stationId,
          name: name.trim(),
          replacing: false,
          code: res.code,
          expiresAt: res.expiresAt,
        });
      } catch (e) {
        if (requestRef.current !== token) return;
        setNameError(e instanceof Error ? e.message : "Не удалось добавить станцию");
      }
    });
  };

  const issue = (stationId: string, stationName: string, replacing = false) => {
    const token = ++requestRef.current;
    setDialog({ step: "issuing", stationId, name: stationName, replacing, error: null });
    void (async () => {
      try {
        const res = unwrapAction(await issueWorkstationCode(venueId, stationId));
        setStations(res.stations);
        if (requestRef.current !== token) return;
        setDialog({ step: "code", stationId, name: stationName, replacing, code: res.code, expiresAt: res.expiresAt });
      } catch (e) {
        if (requestRef.current !== token) return;
        setDialog({
          step: "issuing",
          stationId,
          name: stationName,
          replacing,
          error: e instanceof Error ? e.message : "Не удалось выдать код",
        });
      }
    })();
  };

  const revoke = () => {
    if (!revokeTarget) return;
    setRevokeError(null);
    startRevoke(async () => {
      try {
        setStations(unwrapAction(await revokeWorkstation(venueId, revokeTarget.id)));
        toast.success(`Станция «${revokeTarget.name}» отозвана`);
        setRevokeTarget(null);
      } catch (e) {
        setRevokeError(e instanceof Error ? e.message : "Не удалось отозвать станцию");
      }
    });
  };

  return (
    <div className="flex flex-col gap-5">
      <StationHomeSettings venueId={venueId} initialBlocks={initialHomeBlocks} />
      <StationSoundSetting venueId={venueId} initial={initialCheckInSound} />

      <ProfileSection
        title="Рабочие станции"
        description={`Активных станций: ${activeCount}`}
        actions={
          stations !== null && (
            <Button size="sm" onClick={openCreate}>
              <Plus className="size-4" />
              Добавить станцию
            </Button>
          )
        }
      >
        {stations === null ? (
          <div role="alert" className="flex flex-wrap items-center gap-3">
            <p className="text-[13px] text-destructive">{reloadError ?? "Не удалось загрузить станции"}</p>
            <Button variant="outline" size="sm" disabled={reloading} onClick={reload}>
              {reloading ? "Загружаем…" : "Повторить"}
            </Button>
          </div>
        ) : stations.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">
            Станций пока нет. Добавьте компьютер у стойки, и он получит доступ к резервам и гостям.
          </p>
        ) : (
          <ul className="flex flex-col divide-y">
            {stations.map((s) => {
              const status = STATUS[s.status] ?? STATUS.blocked;
              const approved = [s.approvedBy ? `Подключил ${s.approvedBy}` : null, when(s.approvedAt)]
                .filter(Boolean)
                .join(", ");
              const silent = s.status === "active" && neverReported(s);
              return (
                <li key={s.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium">{s.name}</span>
                      <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
                    </div>
                    {s.status === "pending" && (
                      <p className="text-[13px] text-muted-foreground">
                        {s.codeExpiresAt && new Date(s.codeExpiresAt).getTime() > nowMs ? `Код действует до ${formatClock(s.codeExpiresAt, timezone)}` : "Код истёк"}
                      </p>
                    )}
                    {s.status === "blocked" && (
                      <p className="text-[13px] text-destructive">Причина: {blockReason(s.closeReason)}</p>
                    )}
                    <p className="text-[13px] text-muted-foreground">
                      {[
                        approved || null,
                        silent
                          ? "Ещё не выходила на связь"
                          : s.lastSeenAt
                            ? `Последний раз ${when(s.lastSeenAt)}`
                            : null,
                        s.lastIp ? `Адрес ${s.lastIp}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    {s.status === "active" && s.activeUser && (
                      <p className="text-[13px] text-muted-foreground">Сейчас работает: {s.activeUser}</p>
                    )}
                  </div>
                  {s.status !== "revoked" && (
                    <div className="flex shrink-0 gap-2">
                      <Button variant="outline" size="sm" onClick={() => issue(s.id, s.name, s.status === "active")}>
                        Новый код
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setRevokeError(null);
                          setRevokeTarget(s);
                        }}
                      >
                        Отозвать
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </ProfileSection>

      {shown && (
        <StationCodeDialog
          open={dialog !== null}
          state={shown}
          origin={origin}
          name={name}
          onNameChange={setName}
          nameError={nameError}
          creating={creating}
          onCreate={create}
          onReissue={issue}
          onClose={closeDialog}
        />
      )}

      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        tone="destructive"
        title={`Отозвать станцию «${revokeTarget?.name ?? ""}»?`}
        description="Все входы на ней закроются сразу. Чтобы вернуть, компьютер придётся зарегистрировать заново."
        confirmLabel="Отозвать станцию"
        pendingLabel="Отзываем…"
        busy={revoking}
        error={revokeError}
        onConfirm={revoke}
      />
    </div>
  );
}

function StationCodeDialog({
  open,
  state,
  origin,
  name,
  onNameChange,
  nameError,
  creating,
  onCreate,
  onReissue,
  onClose,
}: {
  open: boolean;
  state: CodeDialog;
  origin: string;
  name: string;
  onNameChange: (value: string) => void;
  nameError: string | null;
  creating: boolean;
  onCreate: () => void;
  onReissue: (stationId: string, name: string, replacing?: boolean) => void;
  onClose: () => void;
}) {
  // Обратный отсчёт: остаток считается при каждой отрисовке, таймер лишь перерисовывает
  // раз в секунду и останавливается на нуле.
  const [, tick] = useState(0);
  const expiresAt = state.step === "code" ? state.expiresAt : null;
  useEffect(() => {
    if (!expiresAt) return;
    const end = new Date(expiresAt).getTime();
    const timer = setInterval(() => {
      tick((n) => n + 1);
      if (Date.now() >= end) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);

  const left = expiresAt ? new Date(expiresAt).getTime() - Date.now() : 0;
  const expired = state.step === "code" && left <= 0;
  const stationUrl = `${origin}/workstation`;

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Скопировано");
    } catch {
      toast.error("Не удалось скопировать. Выделите код и скопируйте вручную.");
    }
  };

  const submitOnHotkey = (event: React.KeyboardEvent) => {
    if (state.step !== "name") return;
    if (!isConfirmHotkey(hotkeyEventFrom(event))) return;
    if (hotkeyFromPopup(event.target as HTMLElement)) return;
    event.preventDefault();
    event.stopPropagation();
    onCreate();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o && !creating) onClose();
      }}
    >
      <DialogContent onKeyDown={submitOnHotkey}>
        {state.step === "name" && (
          <>
            <DialogHeader>
              <DialogIcon tone="default" icon={MonitorSmartphone} />
              <DialogTitle>Новая рабочая станция</DialogTitle>
              <DialogDescription>
                Назовите компьютер, например «Стойка хостес». Код для подключения появится после создания.
              </DialogDescription>
            </DialogHeader>
            <form
              id="station-name-form"
              className="space-y-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                onCreate();
              }}
            >
              <Label htmlFor="station-name">Название</Label>
              <Input
                id="station-name"
                value={name}
                maxLength={60}
                autoFocus
                autoComplete="off"
                placeholder="Стойка хостес"
                onChange={(e) => onNameChange(e.target.value)}
              />
              {nameError && <p className="text-xs text-destructive">{nameError}</p>}
            </form>
            <DialogFooter hint={<DialogHotkeyHint keys={["⌘", "↵"]} label="создать" />}>
              <Button type="button" variant="outline" onClick={onClose} disabled={creating}>
                Отмена
              </Button>
              <Button type="submit" form="station-name-form" disabled={creating || name.trim() === ""}>
                {creating && <Loader2 className="mr-2 size-4 animate-spin" />}
                {creating ? "Создаём…" : "Создать"}
              </Button>
            </DialogFooter>
          </>
        )}

        {state.step === "issuing" && (
          <>
            <DialogHeader>
              <DialogIcon tone="default" icon={MonitorSmartphone} />
              <DialogTitle>Код для «{state.name}»</DialogTitle>
              <DialogDescription>
                {state.error ? "Код выдать не удалось." : "Выдаём код…"}
              </DialogDescription>
            </DialogHeader>
            {state.error ? (
              <p className="text-sm text-destructive">{state.error}</p>
            ) : (
              <div className="flex justify-center py-4">
                <Loader2 className="size-5 animate-spin text-muted-foreground" />
              </div>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Закрыть
              </Button>
              {state.error && (
                <Button type="button" onClick={() => onReissue(state.stationId, state.name, state.replacing)}>
                  Повторить
                </Button>
              )}
            </DialogFooter>
          </>
        )}

        {state.step === "code" && (
          <>
            <DialogHeader>
              <DialogIcon tone="default" icon={MonitorSmartphone} />
              <DialogTitle>Код для «{state.name}»</DialogTitle>
              <DialogDescription>
                Откройте на компьютере у стойки адрес {stationUrl} и введите код.
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col items-center gap-2 rounded-[10px] border bg-muted/30 px-4 py-6">
              <p
                className={
                  "text-4xl font-semibold tabular-nums tracking-wide " + (expired ? "text-muted-foreground line-through" : "")
                }
                aria-label={`Код ${state.code.split("").join(" ")}`}
              >
                {groupCode(state.code)}
              </p>
              <p className="text-[13px] text-muted-foreground" aria-live="off">
                {expired ? "Код истёк" : `Действует ещё ${formatLeft(left)}`}
              </p>
            </div>
            {state.replacing && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                Компьютер, который сейчас подключён к станции, отключится, когда этот код введут на другом.
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Готово
              </Button>
              {expired ? (
                <Button type="button" onClick={() => onReissue(state.stationId, state.name, state.replacing)}>
                  Новый код
                </Button>
              ) : (
                <Button type="button" onClick={() => copy(state.code)}>
                  <Copy className="mr-2 size-4" />
                  Скопировать
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
