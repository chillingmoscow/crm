import type { Metadata } from "next";

import { StockActsPage } from "../_components/stock-acts-page";

export const metadata: Metadata = { title: "Акты переработки" };

/** «Документы → Акты переработки»: свои акты, очередь ответственного и проведённые за месяц. */
export default function ProcessingActsPage() {
  return <StockActsPage kind="processing" />;
}
