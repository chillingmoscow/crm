import type { Metadata } from "next";

import { confirmLinkPath } from "@/lib/auth/auth-errors";
import { LinkCheckFailed } from "../../_components/auth-ui";

export const metadata: Metadata = { title: "Не удалось проверить ссылку" };

/**
 * Сюда ведёт `/auth/confirm`, когда ссылку из письма не удалось проверить (нет
 * связи, много попыток). Ссылка ещё живая: кнопка открывает её ещё раз. Адрес
 * собираем сами из параметров, поэтому увести на чужой сайт он не может.
 */
export default async function ConfirmRetryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const one = (key: string) => (typeof params[key] === "string" ? params[key] : "");
  return (
    <LinkCheckFailed
      href={confirmLinkPath("/auth/confirm", {
        token_hash: one("token_hash"),
        type: one("type"),
        next: one("next"),
      })}
    />
  );
}
