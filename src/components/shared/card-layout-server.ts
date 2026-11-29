import "server-only";
import { cookies } from "next/headers";
import { CARD_ASIDE_COOKIE } from "./card-layout-cookie";

/** Скрыта ли боковая панель карточки — для первой отрисовки и скелетона. */
export async function readCardAsideHidden(): Promise<boolean> {
  return (await cookies()).get(CARD_ASIDE_COOKIE)?.value === "1";
}
