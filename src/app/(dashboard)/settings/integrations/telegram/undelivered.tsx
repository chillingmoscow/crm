"use client";
import { useState, useTransition } from "react";
import { RotateCw, Send, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/shared/confirm-dialog";
import { LocalDateTime } from "@/components/shared/local-date-time";
import { candidateError } from "@/lib/candidates/errors";
import { countRu } from "@/lib/format/plural";
import { IntegrationSection } from "../_components/integration-layout";
import { dismissDeliveries, retryDeliveries, type DeliveryKind, type UndeliveredItem } from "./delivery-actions";

const KIND: Record<DeliveryKind, string> = { notify: "Новая анкета", hired: "Приём сотрудника", chat_invites: "Приглашения в чаты" };

export function Undelivered({ initial }: { initial: UndeliveredItem[] }) {
  const [items, setItems] = useState(initial), [busy, start] = useTransition();
  const { confirm, dialog } = useConfirm();
  if (!items.length) return null;
  const run = (ids: string[], retry: boolean) => start(async () => {
    try {
      if (retry) await retryDeliveries(ids); else await dismissDeliveries(ids);
      setItems(list => list.filter(i => !ids.includes(i.id)));
      toast.success(retry ? "Отправим в течение минуты" : "Больше не отправляем");
    } catch (e) { toast.error(candidateError(e, "Не удалось выполнить действие")); }
  });
  const count = countRu(items.length, "сообщение", "сообщения", "сообщений");
  const runAll = async (retry: boolean) => {
    const ok = await confirm(retry
      ? { title: `Отправить снова ${count}?`, description: "Они уйдут в чаты, в том числе старые", confirmLabel: "Отправить все", tone: "warning", icon: Send }
      : { title: `Не отправлять ${count}?`, description: "Они пропадут из списка, вернуть их будет нельзя", confirmLabel: "Не отправлять", tone: "warning", icon: X });
    if (ok) run(items.map(i => i.id), retry);
  };
  return <IntegrationSection id="undelivered" title={`Не доставлено: ${items.length}`}
    description="Причина указана под каждым сообщением. Отправьте снова то, что ещё нужно, остальное уберите"
    actions={items.length > 1 ? <div className="flex flex-col-reverse items-start gap-2 sm:flex-row sm:items-center">
      <Button variant="ghost" size="sm" disabled={busy} className="text-muted-foreground" onClick={() => runAll(false)}>Не отправлять все</Button>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => runAll(true)}><RotateCw className="size-4" />Отправить все снова</Button>
    </div> : null}>
    {dialog}
    <ul className="divide-y">{items.map(item => <li key={item.id} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:gap-4">
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm"><span className="font-medium">{KIND[item.kind]}</span>{item.name ? `: ${item.name}` : ""}</p>
        <p className="text-xs text-muted-foreground"><LocalDateTime value={item.created_at} variant="dayTime" /></p>
        {item.error ? <p className="break-words text-xs text-muted-foreground">{item.error}</p> : null}
      </div>
      <div className="flex shrink-0 gap-1">
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => run([item.id], true)}>Отправить снова</Button>
        <Button variant="ghost" size="sm" disabled={busy} className="text-muted-foreground" onClick={() => run([item.id], false)}>Не отправлять</Button>
      </div>
    </li>)}</ul>
  </IntegrationSection>;
}
