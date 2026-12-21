import type { Metadata } from "next";

import { StockActsPage } from "../_components/stock-acts-page";

export const metadata: Metadata = { title: "Акты приготовлений" };

/** «Документы → Акты приготовлений»: свои акты, очередь ответственного и проведённые за месяц. */
export default function CookingActsPage() {
  return <StockActsPage kind="cooking" />;
}
